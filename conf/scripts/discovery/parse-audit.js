#!/usr/bin/env node
/* eslint-disable */
'use strict';

// Parse the line-delimited JSON from `yarn audit --json` into a compact summary.
// Usage: node conf/scripts/discovery/parse-audit.js <audit.json>

const fs = require('fs');
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('pass the audit.json path'); process.exit(1); }

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
const advisories = new Map(); // id -> {module, severity, title, range, url, dev}
let summary = null;

for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch (e) { continue; }
    if (obj.type === 'auditAdvisory') {
        const a = obj.data.advisory;
        const resolution = obj.data.resolution || {};
        advisories.set(a.id, {
            module: a.module_name,
            severity: a.severity,
            title: a.title,
            range: a.vulnerable_versions,
            patched: a.patched_versions,
            dev: !!resolution.dev,
            url: a.url
        });
    } else if (obj.type === 'auditSummary') {
        summary = obj.data;
    }
}

const bySev = { critical: [], high: [], moderate: [], low: [], info: [] };
for (const a of advisories.values()) (bySev[a.severity] || (bySev[a.severity] = [])).push(a);

const sevCounts = {};
for (const s of Object.keys(bySev)) sevCounts[s] = bySev[s].length;

const runtimeVsDev = { runtime: 0, dev: 0 };
for (const a of advisories.values()) a.dev ? runtimeVsDev.dev++ : runtimeVsDev.runtime++;

// distinct modules by severity (dedup multiple advisories on same module)
const modulesBySev = {};
for (const s of ['critical', 'high', 'moderate', 'low']) {
    modulesBySev[s] = [...new Set(bySev[s].map((a) => a.module))].sort();
}

console.log(JSON.stringify({
    distinctAdvisories: advisories.size,
    advisoryCountBySeverity: sevCounts,
    advisoryRuntimeVsDev: runtimeVsDev,
    yarnReportedVulnerabilities: summary ? summary.vulnerabilities : null,
    totalDependenciesScanned: summary ? summary.totalDependencies : null,
    distinctModulesBySeverity: modulesBySev
}, null, 2));
