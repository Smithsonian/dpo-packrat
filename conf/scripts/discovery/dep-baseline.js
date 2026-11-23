#!/usr/bin/env node
/* eslint-disable */
'use strict';

// Dependency-surface baseline for the modernization program.
// Read-only. Run from the repo root: `node conf/scripts/discovery/dep-baseline.js`
// Re-run after the work to produce the before/after scorecard.

const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();

function readJSON(p) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { return null; }
}

// ---- 1. yarn.lock tree shape ----------------------------------------------
function analyzeLock(lockPath) {
    if (!fs.existsSync(lockPath)) return { error: 'missing ' + lockPath };
    const text = fs.readFileSync(lockPath, 'utf8').replace(/\r/g, '');
    const blocks = text.split(/\n\n/);
    const nameVers = new Map(); // name -> Set(version)
    let resolvedBlocks = 0;
    for (const b of blocks) {
        const first = b.split('\n').find((l) => l && !l.startsWith(' ') && !l.startsWith('#'));
        const vm = b.match(/^\s+version\s+"([^"]+)"/m);
        if (!first || !vm) continue;
        resolvedBlocks++;
        const ver = vm[1];
        const specs = first.replace(/:\s*$/, '').split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
        const seen = new Set();
        for (const s of specs) {
            const at = s.lastIndexOf('@');
            const n = at > 0 ? s.slice(0, at) : s;
            if (seen.has(n)) continue;
            seen.add(n);
            if (!nameVers.has(n)) nameVers.set(n, new Set());
            nameVers.get(n).add(ver);
        }
    }
    let multiVersion = 0;
    const worst = [];
    for (const [n, vs] of nameVers) {
        if (vs.size > 1) { multiVersion++; worst.push([n, vs.size]); }
    }
    worst.sort((a, b) => b[1] - a[1]);
    return {
        resolvedBlocks,
        uniqueNames: nameVers.size,
        extraDuplicateEntries: resolvedBlocks - nameVers.size,
        multiVersionNames: multiVersion,
        top15MostDuplicated: worst.slice(0, 15).map(([n, c]) => n + ' x' + c)
    };
}

// ---- 2. direct dependency counts ------------------------------------------
function directDeps() {
    const pkgs = ['package.json', 'server/package.json', 'client/package.json', 'common/package.json', 'e2e/package.json'];
    const out = {};
    let total = 0;
    for (const p of pkgs) {
        const full = path.join(ROOT, p);
        const j = readJSON(full);
        if (!j) { out[p] = '(missing)'; continue; }
        const dep = Object.keys(j.dependencies || {}).length;
        const dev = Object.keys(j.devDependencies || {}).length;
        const opt = Object.keys(j.optionalDependencies || {}).length;
        out[p] = { dep, dev, opt, total: dep + dev + opt };
        total += dep + dev + opt;
    }
    out.GRAND_TOTAL_DIRECT = total;
    return out;
}

// ---- 3. flagged direct deps (EOL / deprecated / supply-chain / git-pinned) -
// Hand-maintained from the Aug assessment; update verdicts as phases land.
function flaggedDeps() {
    const pkgs = ['package.json', 'server/package.json', 'client/package.json', 'common/package.json', 'e2e/package.json'];
    const allDirect = {};
    for (const p of pkgs) {
        const j = readJSON(path.join(ROOT, p));
        if (!j) continue;
        Object.assign(allDirect, j.dependencies, j.devDependencies, j.optionalDependencies);
    }
    const gitPinned = Object.entries(allDirect).filter(([, v]) => typeof v === 'string' && (v.includes('git+') || v.includes('github')));
    const knownEolOrDead = ['react-scripts', 'react-app-rewired', 'customize-cra', 'customize-cra-react-refresh',
        'apollo-server-express', 'graphql-tools', 'ldapjs', 'mui-datatables', 'react-helmet', 'graphql.macro',
        '@material/tooltip', 'prop-types', 'randomatic', 'formik-material-ui', 'lerna',
        '@material-ui/core', '@material-ui/icons', '@material-ui/lab', '@material-ui/pickers', '@material-ui/data-grid'];
    const presentEol = knownEolOrDead.filter((n) => n in allDirect).map((n) => n + ' ' + allDirect[n]);
    return {
        pinnedNode: (readJSON(path.join(ROOT, 'package.json')) || {}).volta || null,
        gitPinnedDeps: gitPinned.map(([n, v]) => n + ' -> ' + v),
        eolOrDeadDirectDepsPresent: presentEol,
        eolOrDeadCount: presentEol.length
    };
}

const report = {
    capturedAt: process.env.DISCOVERY_STAMP || '(set DISCOVERY_STAMP to record)',
    commit: process.env.DISCOVERY_COMMIT || '(set DISCOVERY_COMMIT)',
    lockTree: analyzeLock(path.join(ROOT, 'yarn.lock')),
    directDependencies: directDeps(),
    flagged: flaggedDeps()
};

console.log(JSON.stringify(report, null, 2));
