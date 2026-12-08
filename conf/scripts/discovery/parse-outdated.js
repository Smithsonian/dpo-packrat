#!/usr/bin/env node
/* eslint-disable */
'use strict';

// Parse `yarn outdated --json` into a compact majors-behind summary (direct deps).
// Usage: node conf/scripts/discovery/parse-outdated.js <outdated.json>

const fs = require('fs');
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('pass the outdated.json path'); process.exit(1); }

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
let body = null;
for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch (e) { continue; }
    if (obj.type === 'table' && obj.data && obj.data.body) body = obj.data.body;
}
if (!body) { console.log(JSON.stringify({ error: 'no table body — nothing outdated or wrong format' })); process.exit(0); }

function major(v) { const m = String(v).replace(/^[^0-9]*/, '').split('.'); return parseInt(m[0], 10); }

const rows = body.map((r) => ({ name: r[0], current: r[1], wanted: r[2], latest: r[3] }));
let majorsBehind = 0, atLatest = 0;
const bigJumps = [];
for (const r of rows) {
    const cm = major(r.current), lm = major(r.latest);
    const behind = (Number.isFinite(cm) && Number.isFinite(lm)) ? lm - cm : null;
    if (behind !== null && behind > 0) majorsBehind++;
    if (r.current === r.latest) atLatest++;
    if (behind !== null && behind >= 3) bigJumps.push(`${r.name} ${r.current} -> ${r.latest} (+${behind} major)`);
}
bigJumps.sort();

console.log(JSON.stringify({
    totalOutdatedDirect: rows.length,
    atOrAboveLatest: atLatest,
    behindAtLeastOneMajor: majorsBehind,
    behind3PlusMajors: bigJumps.length,
    biggestJumps: bigJumps
}, null, 2));
