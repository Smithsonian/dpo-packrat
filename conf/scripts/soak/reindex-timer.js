#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * Staging soak Solr reindex timer + doc-count check.
 *
 * Times a full Solr reindex and records object + metadata doc counts, comparing to the known
 * baseline (~4h3m, ~1.37M docs — prod 2026-11-22). Polls GET /solr/index/status
 * ({progress:{phase, processed, total, startTime, endTime, error}}); phases are
 * eIdle=0 eDeleting=1 eObjects=2 eMetadata=3 eCompleted=4 eError=5. `processed` resets per
 * phase, so object/metadata counts are captured as the per-phase max seen while polling.
 *
 * Status + trigger require auth, so a login is performed. No secrets stored — creds via env.
 *
 * Live:   REINDEX_BASE=https://packrat-test.si.edu:8443 REINDEX_INSECURE=1 \
 *         REINDEX_EMAIL=... REINDEX_PASSWORD=... [REINDEX_TRIGGER=1] \
 *         [REINDEX_POLL_MS=30000] [REINDEX_TIMEOUT_MS=21600000] [REINDEX_OUT=poll.jsonl] \
 *         node conf/scripts/soak/reindex-timer.js
 * Replay: node conf/scripts/soak/reindex-timer.js --replay poll.jsonl   (offline logic test)
 *
 * Baselines: REINDEX_BASELINE_SECONDS (default 14580), REINDEX_BASELINE_DOCS (default 1368183).
 * Exit: 0 completed; 1 reindex errored/timed out.
 */

const fs = require('fs');

const PHASE = { 0: 'idle', 1: 'deleting', 2: 'objects', 3: 'metadata', 4: 'completed', 5: 'error' };
const JSON_ONLY = process.argv.includes('--json');
const baseSeconds = parseInt(process.env.REINDEX_BASELINE_SECONDS || '14580', 10);
const baseDocs = parseInt(process.env.REINDEX_BASELINE_DOCS || '1368183', 10);

function newAcc() {
    return { startTime: null, endTime: null, firstWall: null, lastWall: null,
        sawRunning: false, objectsDocs: 0, metadataDocs: 0, phases: [], lastPhase: null,
        error: null, done: false };
}

// Pure accumulation — shared by live poll + replay so the logic is testable offline.
function accumulate(acc, progress, wallMs) {
    if (!progress) return acc;
    const p = progress;
    if (acc.firstWall == null) acc.firstWall = wallMs;
    acc.lastWall = wallMs;
    if (p.phase === 1 || p.phase === 2 || p.phase === 3) acc.sawRunning = true;
    // Only latch startTime once a running phase is seen, so a stale eCompleted snapshot
    // from a prior run (with an old startTime) can't poison the elapsed calculation.
    if (acc.sawRunning && p.startTime && !acc.startTime) acc.startTime = p.startTime;
    if (p.phase === 2) acc.objectsDocs = Math.max(acc.objectsDocs, p.processed || 0);
    if (p.phase === 3) acc.metadataDocs = Math.max(acc.metadataDocs, p.processed || 0);
    if (acc.lastPhase !== p.phase) { acc.phases.push(PHASE[p.phase] ?? String(p.phase)); acc.lastPhase = p.phase; }
    // Only honor a terminal phase once we've actually seen a running phase, so a
    // stale eCompleted from a prior run doesn't end us immediately.
    if (acc.sawRunning && (p.phase === 4 || p.phase === 5)) {
        acc.done = true;
        acc.endTime = p.endTime || acc.endTime;
        if (p.phase === 5) acc.error = p.error || 'reindex error';
    }
    return acc;
}

function summarize(acc) {
    let elapsedSec = null;
    if (acc.startTime && acc.endTime) elapsedSec = (Date.parse(acc.endTime) - Date.parse(acc.startTime)) / 1000;
    else if (acc.firstWall != null && acc.lastWall != null) elapsedSec = (acc.lastWall - acc.firstWall) / 1000;
    const totalDocs = acc.objectsDocs + acc.metadataDocs;
    const fmtDur = (s) => s == null ? 'n/a' : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m${String(Math.floor(s % 60)).padStart(2, '0')}s`;
    return {
        done: acc.done, error: acc.error,
        phases: acc.phases.join(' → '),
        objectsDocs: acc.objectsDocs, metadataDocs: acc.metadataDocs, totalDocs,
        elapsedSeconds: elapsedSec, elapsed: fmtDur(elapsedSec),
        vsBaseline: {
            baselineElapsed: fmtDur(baseSeconds),
            elapsedDeltaPct: elapsedSec != null ? +(((elapsedSec - baseSeconds) / baseSeconds) * 100).toFixed(1) : null,
            baselineDocs: baseDocs,
            docsDelta: totalDocs - baseDocs
        }
    };
}

function printSummary(s) {
    if (JSON_ONLY) { console.log(JSON.stringify(s, null, 2)); return; }
    console.log('\nReindex result:');
    console.log(`  phases: ${s.phases}`);
    console.log(`  docs: objects=${s.objectsDocs} metadata=${s.metadataDocs} total=${s.totalDocs} (baseline ${s.vsBaseline.baselineDocs}, Δ ${s.vsBaseline.docsDelta})`);
    console.log(`  elapsed: ${s.elapsed} (baseline ${s.vsBaseline.baselineElapsed}, Δ ${s.vsBaseline.elapsedDeltaPct}%)`);
    if (s.error) console.log(`  ERROR: ${s.error}`);
    console.log('');
}

// ---- replay mode (offline logic test / re-analysis) ----
const ri = process.argv.indexOf('--replay');
if (ri >= 0) {
    const f = process.argv[ri + 1];
    if (!f || !fs.existsSync(f)) { console.error('pass the poll jsonl file'); process.exit(2); }
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
    const acc = newAcc();
    const poll = parseInt(process.env.REINDEX_POLL_MS || '30000', 10);
    lines.forEach((l, i) => {
        const o = JSON.parse(l);
        const progress = o.progress || o;
        accumulate(acc, progress, i * poll);
    });
    const s = summarize(acc);
    printSummary(s);
    process.exit(s.done && !s.error ? 0 : 1);
}

// ---- live mode ----
const base = process.env.REINDEX_BASE;
if (!base) { console.error('REINDEX_BASE required (or use --replay)'); process.exit(2); }
if (process.env.REINDEX_INSECURE === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
if (typeof fetch !== 'function') { console.error('global fetch unavailable — need Node 18+'); process.exit(2); }
const url = (p) => base.replace(/\/$/, '') + p;
const pollMs = parseInt(process.env.REINDEX_POLL_MS || '30000', 10);
const timeoutMs = parseInt(process.env.REINDEX_TIMEOUT_MS || String(6 * 3600 * 1000), 10);
const outFile = process.env.REINDEX_OUT || null;

async function login() {
    const email = process.env.REINDEX_EMAIL, password = process.env.REINDEX_PASSWORD;
    if (!email || !password) { console.error('REINDEX_EMAIL/REINDEX_PASSWORD required for the authed status endpoint'); process.exit(2); }
    const res = await fetch(url(process.env.REINDEX_LOGIN_PATH || '/auth/login'), {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [process.env.REINDEX_EMAIL_FIELD || 'email']: email, [process.env.REINDEX_PASSWORD_FIELD || 'password']: password })
    });
    const sc = res.headers.get('set-cookie');
    if (!sc) { console.error(`login failed (HTTP ${res.status}, no cookie)`); process.exit(2); }
    return sc.split(/,(?=\s*\w+=)/).map((c) => c.split(';')[0].trim()).join('; ');
}

(async () => {
    const cookie = await login();
    if (process.env.REINDEX_TRIGGER === '1') {
        const r = await fetch(url('/solr/index'), { method: 'POST', headers: { Cookie: cookie } });
        const j = await r.json().catch(() => ({}));
        console.log(`trigger: ${JSON.stringify(j)}`);
    } else {
        console.log('attaching to an in-progress/next reindex (set REINDEX_TRIGGER=1 to start one)');
    }
    const acc = newAcc();
    const start = Date.now();
    while (!acc.done) {
        if (Date.now() - start > timeoutMs) { acc.error = 'timeout waiting for reindex'; break; }
        let progress = null;
        try {
            const r = await fetch(url('/solr/index/status'), { headers: { Cookie: cookie } });
            const j = await r.json();
            progress = j.progress;
        } catch (e) { console.error('status poll failed: ' + (e.message || e)); }
        if (progress) {
            if (outFile) fs.appendFileSync(outFile, JSON.stringify({ t: new Date().toISOString(), progress }) + '\n');
            accumulate(acc, progress, Date.now());
            console.log(`${new Date().toISOString()} phase=${PHASE[progress.phase] ?? progress.phase} processed=${progress.processed}/${progress.total}`);
        }
        if (acc.done) break;
        await new Promise((r) => setTimeout(r, pollMs));
    }
    const s = summarize(acc);
    printSummary(s);
    process.exit(s.done && !s.error ? 0 : 1);
})();
