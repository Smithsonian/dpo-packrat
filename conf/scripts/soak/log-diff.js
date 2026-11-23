#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * Staging soak log-diff — the OpenObserve-substitute for error-signature detection.
 *
 * Parses Packrat's JSON-line log file (winston file transport: one JSON object per line,
 * {timestamp, level, message, data, context:{section, caller, ...}}), counts error/warn/crit
 * by signature (level|caller|message), and diffs against a captured baseline so a soak can
 * flag NEW or amplified error signatures introduced by an upgrade.
 *
 * Log file location (prod/staging): <PACKRAT_LOG_ROOT>/<YYYY>/<MM>/PackratLog_YYYY-MM-DD.log
 *
 * Usage:
 *   node conf/scripts/soak/log-diff.js <logfile> [--baseline <baseline.json>] [--since <ISO>]
 *                                      [--levels crit,error,warn] [--write <out.json>] [--json]
 *
 * Modes:
 *   --write <out.json>   capture the current summary AS a baseline (run on a known-good build)
 *   --baseline <file>    compare current vs that baseline; exit nonzero if NEW crit/error appear
 *
 * Exit code: 0 clean; 1 new crit/error signatures vs baseline; 2 usage/parse error.
 */

const fs = require('fs');

function arg(name, def) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
function flag(name) { return process.argv.includes(name); }

const logfile = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
if (!logfile) { console.error('pass the log file path as the first argument'); process.exit(2); }
if (!fs.existsSync(logfile)) { console.error('log file not found: ' + logfile); process.exit(2); }

const levels = new Set((arg('--levels', 'crit,error,warn')).split(',').map((s) => s.trim()));
const since = arg('--since', null);
const sinceT = since ? Date.parse(since) : null;
const baselinePath = arg('--baseline', null);
const writePath = arg('--write', null);
const JSON_ONLY = flag('--json');

const text = fs.readFileSync(logfile, 'utf8');
const lines = text.split(/\r?\n/);

const counts = { crit: 0, error: 0, warn: 0, info: 0, debug: 0, perf: 0, unparsed: 0 };
const sigCounts = new Map(); // signature -> count
let considered = 0;

for (const line of lines) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch (_) { counts.unparsed++; continue; }
    const level = o.level;
    if (level in counts) counts[level]++; else counts.unparsed++;
    if (!levels.has(level)) continue;
    if (sinceT && o.timestamp && Date.parse(o.timestamp) < sinceT) continue;
    considered++;
    const caller = (o.context && o.context.caller) || '(no-caller)';
    const sig = `${level}|${caller}|${o.message}`;
    sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
}

const summary = {
    logfile,
    capturedAt: new Date().toISOString(),
    levelFilter: [...levels],
    since: since || null,
    levelCounts: counts,
    signatureCount: sigCounts.size,
    signaturesConsidered: considered,
    signatures: Object.fromEntries([...sigCounts.entries()].sort((a, b) => b[1] - a[1]))
};

// --write: emit a baseline and stop.
if (writePath) {
    fs.writeFileSync(writePath, JSON.stringify(summary, null, 2));
    console.log(`baseline written: ${writePath} (${sigCounts.size} signatures, ${considered} lines in ${[...levels].join('/')})`);
    process.exit(0);
}

// --baseline: diff.
let diff = null;
if (baselinePath && fs.existsSync(baselinePath)) {
    const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const prev = base.signatures || {};
    const isErr = (sig) => sig.startsWith('crit|') || sig.startsWith('error|');
    const added = [];     // in current, not in baseline
    const amplified = [];  // count rose materially
    const resolved = [];   // in baseline, gone now
    for (const [sig, n] of sigCounts) {
        if (!(sig in prev)) added.push({ sig, count: n });
        else if (n > prev[sig] * 2 && n - prev[sig] >= 5) amplified.push({ sig, from: prev[sig], to: n });
    }
    for (const sig of Object.keys(prev)) if (!sigCounts.has(sig)) resolved.push({ sig, was: prev[sig] });
    added.sort((a, b) => b.count - a.count);
    const newErrors = added.filter((a) => isErr(a.sig));
    diff = { newSignatures: added, newErrorOrCrit: newErrors, amplified, resolved, baseline: baselinePath };
    summary.diff = diff;
}

if (JSON_ONLY) {
    console.log(JSON.stringify(summary, null, 2));
} else {
    console.log(`\nLog-diff @ ${logfile}`);
    console.log(`  levels=${[...levels].join('/')}${since ? ' since=' + since : ''}`);
    console.log(`  counts: crit=${counts.crit} error=${counts.error} warn=${counts.warn} (info=${counts.info} debug=${counts.debug} perf=${counts.perf} unparsed=${counts.unparsed})`);
    console.log(`  ${sigCounts.size} distinct signatures over ${considered} filtered lines`);
    const top = [...sigCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (top.length) { console.log('  top signatures:'); for (const [sig, n] of top) console.log(`    ${String(n).padStart(6)}  ${sig.slice(0, 110)}`); }
    if (diff) {
        console.log(`\n  vs baseline ${baselinePath}:`);
        console.log(`    NEW error/crit: ${diff.newErrorOrCrit.length}`);
        for (const a of diff.newErrorOrCrit.slice(0, 15)) console.log(`      + (${a.count}) ${a.sig.slice(0, 110)}`);
        console.log(`    new (any level): ${diff.newSignatures.length} · amplified: ${diff.amplified.length} · resolved: ${diff.resolved.length}`);
    }
    console.log('');
}

// Gate: new crit/error signatures vs baseline is a soak red flag.
if (diff && diff.newErrorOrCrit.length > 0) process.exit(1);
process.exit(0);
