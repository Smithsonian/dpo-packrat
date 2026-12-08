#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * Staging soak smoke runner.
 *
 * Non-destructive, repeatable health + transport + latency probe against a running
 * Packrat instance (staging). Records pass/fail and per-check timing (RED-style) so an
 * aggressive-to-green soak has a trustworthy, re-runnable gate. Deep functional paths
 * (ingest / Cook / scene-gen / Voyager article) stay in the manual battery — this covers
 * the automatable, read-mostly subset.
 *
 * No secrets are baked in. Everything is config via env:
 *   SMOKE_BASE         (required) server base URL, e.g. http://localhost:4000
 *                      or https://packrat-test.si.edu:8443
 *   SMOKE_TIMEOUT_MS   per-check timeout (default 15000)
 *   SMOKE_INSECURE     '1' to accept a self-signed/!trusted TLS cert (staging)
 *   SMOKE_JSON         '1' to emit JSON only (for logging/diffing)
 *   SMOKE_BASELINE     optional path to a prior JSON result; flags latency regressions
 *   SMOKE_LAT_FACTOR   regression factor vs baseline (default 2.0)
 *   -- optional authenticated checks (skipped unless SMOKE_LOGIN=1) --
 *   SMOKE_LOGIN        '1' to attempt a login + authenticated GraphQL query
 *   SMOKE_EMAIL        login identifier
 *   SMOKE_PASSWORD     login secret  (pass via env at call time; never commit)
 *   SMOKE_LOGIN_PATH   default /auth/login
 *   SMOKE_EMAIL_FIELD  default 'email'
 *   SMOKE_PASSWORD_FIELD default 'password'
 *   SMOKE_GQL_QUERY    authed GraphQL query string (default a cheap '{ __typename }')
 *
 * Exit code = number of failed checks (0 = all green).
 */

const base = process.env.SMOKE_BASE;
if (!base) { console.error('SMOKE_BASE is required (e.g. http://localhost:4000)'); process.exit(2); }
const TIMEOUT = parseInt(process.env.SMOKE_TIMEOUT_MS || '15000', 10);
const JSON_ONLY = process.env.SMOKE_JSON === '1';
const LAT_FACTOR = parseFloat(process.env.SMOKE_LAT_FACTOR || '2.0');

if (process.env.SMOKE_INSECURE === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
if (typeof fetch !== 'function') { console.error('global fetch unavailable — need Node 18+'); process.exit(2); }

const url = (p) => base.replace(/\/$/, '') + p;

async function timedFetch(path, opts) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT);
    const start = Date.now();
    try {
        const res = await fetch(url(path), { ...opts, signal: ctrl.signal });
        const ms = Date.now() - start;
        return { res, ms };
    } finally { clearTimeout(t); }
}

function record(name, ok, ms, detail, severity) {
    return { name, ok, ms, detail: detail || '', severity: severity || (ok ? 'ok' : 'fail') };
}

async function checkHeartbeat() {
    try {
        const { res, ms } = await timedFetch('/heartbeat', { method: 'GET' });
        const body = await res.text();
        const ok = res.status === 200 && /Successful/i.test(body);
        return record('heartbeat (DB liveness)', ok, ms, `HTTP ${res.status}`);
    } catch (e) { return record('heartbeat (DB liveness)', false, -1, String(e.message || e)); }
}

async function checkStatus() {
    try {
        const { res, ms } = await timedFetch('/api/status', { method: 'GET' });
        let j = {};
        try { j = await res.json(); } catch (_) {}
        const dbOk = j.database === true;
        const solrOk = j.solr === true;
        const detail = `db=${j.database} solr=${j.solr} edan=${j.edan}`;
        // DB + Solr are hard requirements; EDAN is external and only informational here.
        const ok = res.status === 200 && dbOk && solrOk;
        const out = record('api/status (DB+Solr)', ok, ms, detail);
        if (ok && j.edan !== true) { out.severity = 'warn'; out.detail += ' (EDAN down — informational)'; }
        return out;
    } catch (e) { return record('api/status (DB+Solr)', false, -1, String(e.message || e)); }
}

async function checkSolrStatus() {
    try {
        const { res, ms } = await timedFetch('/solr/index/status', { method: 'GET' });
        return record('solr index status', res.status === 200, ms, `HTTP ${res.status}`);
    } catch (e) { return record('solr index status', false, -1, String(e.message || e)); }
}

async function checkGraphqlTransport() {
    try {
        const { res, ms } = await timedFetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Apollo-Require-Preflight': 'true' },
            body: JSON.stringify({ query: '{ __typename }' })
        });
        let j = {};
        try { j = await res.json(); } catch (_) {}
        const ok = res.status === 200 && j && j.data && j.data.__typename === 'Query';
        return record('graphql transport ({ __typename })', ok, ms, `HTTP ${res.status} __typename=${j?.data?.__typename}`);
    } catch (e) { return record('graphql transport ({ __typename })', false, -1, String(e.message || e)); }
}

async function doLoginAndAuthedQuery(results) {
    const emailField = process.env.SMOKE_EMAIL_FIELD || 'email';
    const passField = process.env.SMOKE_PASSWORD_FIELD || 'password';
    const loginPath = process.env.SMOKE_LOGIN_PATH || '/auth/login';
    const email = process.env.SMOKE_EMAIL;
    const password = process.env.SMOKE_PASSWORD;
    if (!email || !password) { results.push(record('login', false, -1, 'SMOKE_EMAIL/SMOKE_PASSWORD not set')); return null; }

    let cookie = null;
    try {
        const { res, ms } = await timedFetch(loginPath, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [emailField]: email, [passField]: password }),
            redirect: 'manual'
        });
        const sc = res.headers.get('set-cookie');
        if (sc) cookie = sc.split(/,(?=\s*\w+=)/).map((c) => c.split(';')[0].trim()).join('; ');
        const ok = (res.status >= 200 && res.status < 400) && !!cookie;
        results.push(record('login', ok, ms, `HTTP ${res.status}${cookie ? ' (cookie set)' : ' (no cookie)'}`));
        if (!ok) return null;
    } catch (e) { results.push(record('login', false, -1, String(e.message || e))); return null; }

    const query = process.env.SMOKE_GQL_QUERY || '{ __typename }';
    try {
        const { res, ms } = await timedFetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Apollo-Require-Preflight': 'true', Cookie: cookie },
            body: JSON.stringify({ query })
        });
        let j = {};
        try { j = await res.json(); } catch (_) {}
        const ok = res.status === 200 && j && !j.errors;
        results.push(record('graphql authed query', ok, ms, `HTTP ${res.status}${j.errors ? ' errors=' + JSON.stringify(j.errors).slice(0, 120) : ''}`));
    } catch (e) { results.push(record('graphql authed query', false, -1, String(e.message || e))); }
    return cookie;
}

function applyBaseline(results) {
    const p = process.env.SMOKE_BASELINE;
    if (!p) return;
    let base;
    try { base = JSON.parse(require('fs').readFileSync(p, 'utf8')); } catch (_) { return; }
    const prev = {};
    for (const r of (base.checks || [])) prev[r.name] = r.ms;
    for (const r of results) {
        const was = prev[r.name];
        if (r.ok && was > 0 && r.ms > 0 && r.ms > was * LAT_FACTOR) {
            r.severity = 'warn';
            r.detail += ` [latency ${r.ms}ms vs baseline ${was}ms, >${LAT_FACTOR}x]`;
        }
    }
}

(async () => {
    const results = [];
    results.push(await checkHeartbeat());
    results.push(await checkStatus());
    results.push(await checkSolrStatus());
    results.push(await checkGraphqlTransport());
    if (process.env.SMOKE_LOGIN === '1') await doLoginAndAuthedQuery(results);

    applyBaseline(results);

    const fails = results.filter((r) => !r.ok).length;
    const warns = results.filter((r) => r.ok && r.severity === 'warn').length;
    const out = { base, capturedAt: new Date().toISOString(), fails, warns, checks: results };

    if (JSON_ONLY) {
        console.log(JSON.stringify(out, null, 2));
    } else {
        console.log(`\nSmoke @ ${base}`);
        for (const r of results) {
            const tag = r.ok ? (r.severity === 'warn' ? 'WARN' : 'PASS') : 'FAIL';
            const ms = r.ms >= 0 ? `${r.ms}ms` : '  -  ';
            console.log(`  [${tag}] ${ms.padStart(7)}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
        }
        console.log(`\n  ${results.length - fails}/${results.length} passed, ${warns} warn, ${fails} fail\n`);
    }
    process.exit(fails);
})();
