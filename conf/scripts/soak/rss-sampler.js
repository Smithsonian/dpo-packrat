#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * Staging soak RSS/heap sampler — Node-24 memory-leak / drift watch.
 *
 * Polls container memory (via `docker stats`) at an interval over a soak window, appends each
 * sample as JSONL, and summarizes with a linear-regression slope so monotonic growth (a leak
 * tell) is visible. The flat-RSS check in §7.1 of PLAN_DEPENDENCY_SEQUENCING.md.
 *
 * Collect:   SAMPLER_CONTAINER=packrat-server-test [SAMPLER_INTERVAL_MS=60000]
 *            [SAMPLER_COUNT=0] [SAMPLER_DURATION_MS=0] [SAMPLER_OUT=mem.jsonl]
 *            node conf/scripts/soak/rss-sampler.js
 *            (COUNT=0 + DURATION=0 → run until Ctrl-C; summary prints on exit)
 * Summarize: node conf/scripts/soak/rss-sampler.js --summarize mem.jsonl
 *
 * [--gate] exits 1 if any container shows a sustained upward slope (possible leak).
 */

const fs = require('fs');
const { execSync } = require('child_process');

const GATE = process.argv.includes('--gate');
const JSON_ONLY = process.argv.includes('--json');

function parseMemToBytes(s) {
    // docker stats MemUsage looks like "1.234GiB / 32GiB" — take the used part.
    const used = String(s).split('/')[0].trim();
    const m = used.match(/^([\d.]+)\s*([KMGT]?i?B)$/i);
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    const mult = { b: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
        kb: 1000, mb: 1000 ** 2, gb: 1000 ** 3, tb: 1000 ** 4 }[unit] || 1;
    return n * mult;
}

function linregSlopePerHour(points) {
    // points: [{t(ms), y(bytes)}] -> bytes/hour slope + growth fraction
    if (points.length < 2) return { slopePerHour: 0, growthFrac: 0 };
    const t0 = points[0].t;
    const xs = points.map((p) => (p.t - t0) / 1000); // seconds
    const ys = points.map((p) => p.y);
    const n = xs.length;
    const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
    const sxx = xs.reduce((a, b) => a + b * b, 0), sxy = xs.reduce((a, b, i) => a + b * ys[i], 0);
    const denom = n * sxx - sx * sx;
    const slopePerSec = denom === 0 ? 0 : (n * sxy - sx * sy) / denom;
    const first = ys[0], last = ys[ys.length - 1];
    return { slopePerHour: slopePerSec * 3600, growthFrac: first > 0 ? (last - first) / first : 0 };
}

function summarize(samples) {
    const byName = new Map();
    for (const s of samples) {
        if (!Number.isFinite(s.memBytes)) continue;
        if (!byName.has(s.name)) byName.set(s.name, []);
        byName.get(s.name).push({ t: Date.parse(s.t), y: s.memBytes });
    }
    const out = {};
    let leak = false;
    for (const [name, pts] of byName) {
        pts.sort((a, b) => a.t - b.t);
        const ys = pts.map((p) => p.y);
        const { slopePerHour, growthFrac } = linregSlopePerHour(pts);
        // leak heuristic: >5%/hr sustained growth AND >10% total over the window.
        const mb = (b) => Math.round(b / 1024 / 1024);
        const spanHr = pts.length > 1 ? (pts[pts.length - 1].t - pts[0].t) / 3600000 : 0;
        const suspicious = slopePerHour / (ys[0] || 1) > 0.05 && growthFrac > 0.10 && spanHr >= 0.5;
        if (suspicious) leak = true;
        out[name] = {
            samples: pts.length, spanHours: +spanHr.toFixed(2),
            firstMB: mb(ys[0]), lastMB: mb(ys[ys.length - 1]),
            minMB: mb(Math.min(...ys)), maxMB: mb(Math.max(...ys)),
            meanMB: mb(ys.reduce((a, b) => a + b, 0) / ys.length),
            slopeMBperHour: +(slopePerHour / 1024 / 1024).toFixed(2),
            growthPct: +(growthFrac * 100).toFixed(1),
            suspectedLeak: suspicious
        };
    }
    return { containers: out, suspectedLeak: leak };
}

function printSummary(sum) {
    if (JSON_ONLY) { console.log(JSON.stringify(sum, null, 2)); return; }
    console.log('\nRSS/heap summary:');
    for (const [name, c] of Object.entries(sum.containers)) {
        const flag = c.suspectedLeak ? '  ⚠ POSSIBLE LEAK' : '';
        console.log(`  ${name}: ${c.firstMB}→${c.lastMB} MB (min ${c.minMB} / max ${c.maxMB} / mean ${c.meanMB}), ` +
            `slope ${c.slopeMBperHour} MB/hr, growth ${c.growthPct}% over ${c.spanHours}h, n=${c.samples}${flag}`);
    }
    console.log('');
}

// ---- summarize mode ----
const si = process.argv.indexOf('--summarize');
if (si >= 0) {
    const f = process.argv[si + 1];
    if (!f || !fs.existsSync(f)) { console.error('pass the jsonl sample file'); process.exit(2); }
    const samples = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    const sum = summarize(samples);
    printSummary(sum);
    process.exit(GATE && sum.suspectedLeak ? 1 : 0);
}

// ---- collect mode ----
const names = (process.env.SAMPLER_CONTAINER || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!names.length) { console.error('SAMPLER_CONTAINER required (comma-separated container names), or use --summarize'); process.exit(2); }
const interval = parseInt(process.env.SAMPLER_INTERVAL_MS || '60000', 10);
const maxCount = parseInt(process.env.SAMPLER_COUNT || '0', 10);
const duration = parseInt(process.env.SAMPLER_DURATION_MS || '0', 10);
const outFile = process.env.SAMPLER_OUT || null;

const collected = [];
const started = Date.now();
let ticks = 0;
let stopping = false;

function sampleOnce() {
    const fmt = '{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}';
    let raw;
    try {
        raw = execSync(`docker stats --no-stream --format "${fmt}" ${names.join(' ')}`, { encoding: 'utf8', timeout: 20000 });
    } catch (e) {
        console.error('docker stats failed: ' + (e.message || e));
        return;
    }
    const t = new Date().toISOString();
    for (const line of raw.split(/\r?\n/).filter(Boolean)) {
        const [name, mem, memPerc, cpuPerc] = line.split('|');
        const rec = { t, name, memBytes: parseMemToBytes(mem), memRaw: mem, memPerc, cpuPerc };
        collected.push(rec);
        if (outFile) fs.appendFileSync(outFile, JSON.stringify(rec) + '\n');
        console.log(`${t} ${name}: ${mem} (${memPerc} mem, ${cpuPerc} cpu)`);
    }
}

function finish() {
    if (stopping) return; stopping = true;
    printSummary(summarize(collected));
    process.exit(GATE && summarize(collected).suspectedLeak ? 1 : 0);
}

process.on('SIGINT', finish);
process.on('SIGTERM', finish);

sampleOnce(); ticks++;
const timer = setInterval(() => {
    if ((maxCount && ticks >= maxCount) || (duration && Date.now() - started >= duration)) {
        clearInterval(timer); finish(); return;
    }
    sampleOnce(); ticks++;
}, interval);
