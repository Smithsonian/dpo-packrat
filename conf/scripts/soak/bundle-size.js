#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * Client bundle-size baseline + diff (for R2 / the CRA→Vite phase).
 *
 * Scans a built client dir, totals raw + gzip bytes, breaks down by extension, lists the
 * largest assets, and diffs against a captured baseline. Run after `yarn build:prod`.
 *
 * Capture: BUNDLE_DIR=client/build node conf/scripts/soak/bundle-size.js --write base.json
 * Diff:    BUNDLE_DIR=client/build node conf/scripts/soak/bundle-size.js --baseline base.json
 * [--json] machine output. [--top N] largest-N (default 15). [--gzip-max-mb N] skip gzip of
 * files larger than N MB (default 25; keeps big media fast).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function arg(name, def) { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def; }

const dir = process.env.BUNDLE_DIR || arg('--dir', 'client/build');
const TOP = parseInt(arg('--top', '15'), 10);
const GZIP_MAX = parseInt(arg('--gzip-max-mb', '25'), 10) * 1024 * 1024;
const JSON_ONLY = process.argv.includes('--json');
const writePath = arg('--write', null);
const baselinePath = arg('--baseline', null);
const GZIP_EXT = new Set(['.js', '.css', '.html', '.json', '.svg', '.map', '.txt', '.xml', '.wasm']);

if (!fs.existsSync(dir)) { console.error(`bundle dir not found: ${dir} (run yarn build:prod first, or set BUNDLE_DIR)`); process.exit(2); }

function walk(d, acc) {
    for (const name of fs.readdirSync(d)) {
        const full = path.join(d, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) walk(full, acc);
        else acc.push({ full, size: st.size });
    }
    return acc;
}

const files = walk(dir, []);
let totalBytes = 0, totalGzip = 0;
const byExt = {};
const detailed = [];
for (const f of files) {
    const ext = path.extname(f.full).toLowerCase() || '(none)';
    totalBytes += f.size;
    let gz = 0;
    if (GZIP_EXT.has(ext) && f.size <= GZIP_MAX) {
        try { gz = zlib.gzipSync(fs.readFileSync(f.full)).length; } catch (_) { gz = 0; }
    }
    totalGzip += gz;
    if (!byExt[ext]) byExt[ext] = { count: 0, bytes: 0, gzip: 0 };
    byExt[ext].count++; byExt[ext].bytes += f.size; byExt[ext].gzip += gz;
    detailed.push({ file: path.relative(dir, f.full).replace(/\\/g, '/'), bytes: f.size, gzip: gz });
}
detailed.sort((a, b) => b.bytes - a.bytes);

const summary = {
    dir, capturedAt: new Date().toISOString(),
    fileCount: files.length, totalBytes, totalGzip,
    totalMB: +(totalBytes / 1024 / 1024).toFixed(2), totalGzipMB: +(totalGzip / 1024 / 1024).toFixed(2),
    byExt, largest: detailed.slice(0, TOP),
    // full path->bytes map so a diff can tell truly-new/removed files (not just top-N).
    files: Object.fromEntries(detailed.map((f) => [f.file, f.bytes]))
};

if (writePath) {
    fs.writeFileSync(writePath, JSON.stringify(summary, null, 2));
    console.log(`baseline written: ${writePath} (${files.length} files, ${summary.totalMB} MB raw / ${summary.totalGzipMB} MB gzip)`);
    process.exit(0);
}

let diff = null;
if (baselinePath && fs.existsSync(baselinePath)) {
    const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    // Prefer the full file map; fall back to the top-N list for older baselines.
    const prevFiles = base.files || Object.fromEntries((base.largest || []).map((f) => [f.file, f.bytes]));
    const curFiles = {};
    for (const f of detailed) curFiles[f.file] = f.bytes;
    const added = detailed.filter((f) => !(f.file in prevFiles)).slice(0, TOP).map((f) => `${f.file} (+${(f.bytes / 1024).toFixed(0)}KB)`);
    const removed = Object.keys(prevFiles).filter((f) => !(f in curFiles)).slice(0, TOP);
    diff = {
        baseline: baselinePath,
        totalBytesDelta: totalBytes - base.totalBytes,
        totalGzipDelta: totalGzip - base.totalGzip,
        totalPctDelta: base.totalBytes ? +(((totalBytes - base.totalBytes) / base.totalBytes) * 100).toFixed(1) : null,
        newLargeFiles: added, removedLargeFiles: removed
    };
    summary.diff = diff;
}

if (JSON_ONLY) { console.log(JSON.stringify(summary, null, 2)); process.exit(0); }

console.log(`\nBundle @ ${dir}`);
console.log(`  ${files.length} files · ${summary.totalMB} MB raw · ${summary.totalGzipMB} MB gzip`);
console.log('  by extension (top):');
Object.entries(byExt).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8)
    .forEach(([e, v]) => console.log(`    ${e.padEnd(6)} ${String(v.count).padStart(5)} files  ${(v.bytes / 1024 / 1024).toFixed(2)} MB raw  ${(v.gzip / 1024 / 1024).toFixed(2)} MB gzip`));
console.log('  largest:');
summary.largest.slice(0, 10).forEach((f) => console.log(`    ${(f.bytes / 1024).toFixed(0).padStart(7)} KB  ${f.file}`));
if (diff) {
    const sign = (n) => (n >= 0 ? '+' : '') + n;
    console.log(`\n  vs baseline ${baselinePath}:`);
    console.log(`    total raw Δ ${sign((diff.totalBytesDelta / 1024 / 1024).toFixed(2))} MB (${sign(diff.totalPctDelta)}%), gzip Δ ${sign((diff.totalGzipDelta / 1024 / 1024).toFixed(2))} MB`);
    if (diff.newLargeFiles.length) console.log(`    new: ${diff.newLargeFiles.join(', ')}`);
    if (diff.removedLargeFiles.length) console.log(`    removed: ${diff.removedLargeFiles.join(', ')}`);
}
console.log('');
