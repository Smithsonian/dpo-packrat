#!/usr/bin/env node
'use strict';

/**
 * Packrat application acceptance check (read-only).
 *
 * Exercises a running Packrat the way a user does — through the site (nginx) or directly against the
 * loopback app ports on a box — and reports PASS/WARN/FAIL per check. Nothing is created or changed:
 * every request is a GET, a PROPFIND or a GraphQL query (the login creates a session, nothing more).
 *
 * Checks
 *   Site      client page + app bundle load, maintenance page off, security headers, TLS certificate
 *   Server    heartbeat, service status (DB + Solr hard, EDAN informational), Solr index status,
 *             GraphQL auth gate (a gated query, and a gated field hidden behind an allowlisted one,
 *             are both refused without a login)
 *   Session   (when a login is supplied) login, current user, repository browse + second page,
 *             optional search, details + asset grid for a sample scene, first bytes of an asset
 *             download, the scene document over WebDAV (as Voyager loads it), logout
 *   Parity    per-type object totals as the repository browser sees them. Saved with --out and
 *             compared against a run from another system with --baseline (same login on both).
 *
 * Usage
 *   node app_acceptance.js --site https://packrat.si.edu
 *   node app_acceptance.js --site http://127.0.0.1:3001 --server http://127.0.0.1:4001
 *   node app_acceptance.js --site https://packrat.si.edu --out old.json
 *   node app_acceptance.js --site https://packrat-test.si.edu:8443 --baseline old.json
 *
 * Options
 *   --site URL        site / client base (required)
 *   --server URL      server base (default: <site>/server, the nginx route)
 *   --out FILE        write the full result (checks + parity totals) as JSON
 *   --baseline FILE   compare parity totals against a previous --out result
 *   --json            print JSON instead of the table
 *
 * Environment (secrets are read from the environment only and never printed)
 *   ACCEPT_EMAIL, ACCEPT_PASSWORD   login for the session + parity checks (skipped when unset)
 *   ACCEPT_COOKIE                   extra cookie(s) sent on every request, e.g. a staging canary or
 *                                   maintenance bypass cookie: "staging_canary=...; maint_bypass=..."
 *   ACCEPT_SEARCH                   a search term expected to return results
 *   ACCEPT_INSECURE=1               accept an untrusted TLS certificate (reported as WARN)
 *   ACCEPT_AUTH_GATE=0              the target runs with HTTP auth off (non-production NODE_ENV):
 *                                   report the auth-gate checks as SKIP instead of FAIL
 *   ACCEPT_TIMEOUT_MS               per-request timeout (default 20000)
 *   ACCEPT_PARITY_TOLERANCE         percent difference reported as WARN instead of FAIL (default 0.5)
 *
 * Exit code: 0 all pass, 1 warnings, 2 failures.
 */

const fs = require('fs');
const tls = require('tls');

const args = parseArgs(process.argv.slice(2));
if (!args.site) {
    console.error('--site is required (e.g. --site https://packrat.si.edu); see the header of this file');
    process.exit(2);
}
if (typeof fetch !== 'function') {
    console.error('global fetch is unavailable; Node 18 or newer is required');
    process.exit(2);
}

const SITE = args.site.replace(/\/$/, '');
const SERVER = (args.server || `${SITE}/server`).replace(/\/$/, '');
const TIMEOUT = parseInt(process.env.ACCEPT_TIMEOUT_MS || '20000', 10);
const INSECURE = process.env.ACCEPT_INSECURE === '1';
const EXPECT_AUTH_GATE = process.env.ACCEPT_AUTH_GATE !== '0';
const PARITY_TOLERANCE = parseFloat(process.env.ACCEPT_PARITY_TOLERANCE || '0.5');
const EXTRA_COOKIE = process.env.ACCEPT_COOKIE || '';

if (INSECURE)
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const OBJECT_TYPES = { Unit: 1, Project: 2, Subject: 3, Item: 4, CaptureData: 5, Model: 6, Scene: 7 };
const HIERARCHY_COLUMNS = [5, 7, 8]; // unit, subject, item: the repository browser's default columns

const results = [];
const parity = {};
let sessionCookie = '';

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--json')
            out.json = true;
        else if (a === '-h' || a === '--help') {
            console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]);
            process.exit(0);
        } else if (a.startsWith('--'))
            out[a.slice(2)] = argv[++i];
    }
    return out;
}

function record(section, name, status, detail, ms) {
    results.push({ section, name, status, detail: detail || '', ms: ms ?? -1 });
}

function cookieHeader() {
    return [EXTRA_COOKIE, sessionCookie].filter(Boolean).join('; ');
}

async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    const headers = { ...(options.headers || {}) };
    const cookie = cookieHeader();
    if (cookie)
        headers.Cookie = cookie;
    const start = Date.now();
    try {
        const res = await fetch(url, { redirect: 'manual', ...options, headers, signal: controller.signal });
        return { res, ms: Date.now() - start, controller };
    } finally {
        clearTimeout(timer);
    }
}

async function readJSON(res) {
    try {
        return await res.json();
    } catch {
        return null;
    }
}

async function graphql(query, variables) {
    const { res, ms } = await request(`${SERVER}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Apollo-Require-Preflight': 'true' },
        body: JSON.stringify({ query, variables }),
    });
    return { res, ms, body: await readJSON(res) };
}

function errorText(e) {
    return (e && (e.cause?.code || e.cause?.message || e.message)) || String(e);
}

async function check(section, name, fn) {
    try {
        await fn();
    } catch (e) {
        record(section, name, 'FAIL', errorText(e));
    }
}

// ---------------------------------------------------------------------------
// Site
// ---------------------------------------------------------------------------

async function checkSite() {
    let html = '';
    let indexHeaders = null;

    await check('site', 'client page', async () => {
        const { res, ms } = await request(`${SITE}/`);
        indexHeaders = res.headers;
        html = await res.text();
        if (res.status === 503)
            return record('site', 'client page', 'FAIL', 'HTTP 503: the maintenance page is on', ms);
        if (res.status === 502 || res.status === 504)
            return record('site', 'client page', 'FAIL', `HTTP ${res.status}: nginx cannot reach the client container`, ms);
        const ok = res.status === 200 && html.includes('id="root"');
        record('site', 'client page', ok ? 'PASS' : 'FAIL', `HTTP ${res.status}${ok ? '' : ' (no app root element)'}`, ms);
    });

    await check('site', 'app bundle', async () => {
        const match = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
        if (!match)
            return record('site', 'app bundle', 'FAIL', 'no module script in the client page');
        const src = new URL(match[1], `${SITE}/`).toString();
        const { res, ms } = await request(src);
        const type = res.headers.get('content-type') || '';
        const size = (await res.arrayBuffer()).byteLength;
        const ok = res.status === 200 && /javascript/.test(type) && size > 0;
        record('site', 'app bundle', ok ? 'PASS' : 'FAIL', `HTTP ${res.status} ${type || 'no content-type'} ${size} bytes`, ms);
    });

    if (!SITE.startsWith('https:')) {
        record('site', 'security headers', 'SKIP', 'site is plain http (direct to the container); nginx sets these');
        record('site', 'tls certificate', 'SKIP', 'site is plain http');
        return;
    }

    await check('site', 'security headers', async () => {
        if (!indexHeaders)
            return record('site', 'security headers', 'FAIL', 'client page did not respond');
        const expected = ['strict-transport-security', 'x-content-type-options', 'x-frame-options', 'referrer-policy'];
        const missing = expected.filter(h => !indexHeaders.get(h));
        const server = indexHeaders.get('server') || '';
        const versioned = /\d/.test(server);
        if (missing.length)
            record('site', 'security headers', 'FAIL', `missing: ${missing.join(', ')}`);
        else if (versioned)
            record('site', 'security headers', 'WARN', `all present; Server header exposes a version (${server})`);
        else
            record('site', 'security headers', 'PASS', `${expected.length} present; Server: ${server || 'none'}`);
    });

    await check('site', 'tls certificate', async () => {
        const url = new URL(SITE);
        const info = await new Promise((resolve, reject) => {
            const socket = tls.connect({ host: url.hostname, port: Number(url.port || 443), servername: url.hostname, rejectUnauthorized: false }, () => {
                const cert = socket.getPeerCertificate();
                const identityError = tls.checkServerIdentity(url.hostname, cert);
                resolve({ cert, authorized: socket.authorized, authError: socket.authorizationError, identityError });
                socket.end();
            });
            socket.setTimeout(TIMEOUT, () => { socket.destroy(new Error('TLS handshake timed out')); });
            socket.on('error', reject);
        });
        const days = Math.floor((new Date(info.cert.valid_to).getTime() - Date.now()) / 86400000);
        const detail = `expires ${info.cert.valid_to} (${days} days)`;
        if (days < 0)
            return record('site', 'tls certificate', 'FAIL', `expired: ${detail}`);
        if (info.identityError)
            return record('site', 'tls certificate', 'FAIL', `hostname mismatch: ${info.identityError.message}`);
        if (!info.authorized)
            return record('site', 'tls certificate', INSECURE ? 'WARN' : 'FAIL', `not trusted (${info.authError}); ${detail}`);
        record('site', 'tls certificate', days < 14 ? 'FAIL' : days < 30 ? 'WARN' : 'PASS', `trusted; ${detail}`);
    });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

async function checkServer() {
    await check('server', 'heartbeat', async () => {
        const { res, ms } = await request(`${SERVER}/heartbeat`);
        const body = await res.text();
        const ok = res.status === 200 && /Success/i.test(body);
        record('server', 'heartbeat', ok ? 'PASS' : 'FAIL', `HTTP ${res.status}`, ms);
    });

    await check('server', 'service status', async () => {
        const { res, ms } = await request(`${SERVER}/api/status`);
        const j = (await readJSON(res)) || {};
        const detail = `db=${j.database} solr=${j.solr} edan=${j.edan}`;
        if (res.status !== 200 || j.database !== true || j.solr !== true)
            return record('server', 'service status', 'FAIL', `HTTP ${res.status} ${detail}`, ms);
        record('server', 'service status', j.edan === true ? 'PASS' : 'WARN', j.edan === true ? detail : `${detail} (EDAN unreachable)`, ms);
    });

    // Both probes ask only for an id, so nothing sensitive is returned even when a gate is open.
    const gated = 'query {\n  getUser(input: { idUser: 1 }) {\n    User { idUser }\n  }\n}';
    const piggyback = 'query {\n  getCurrentUser {\n    User { idUser }\n  }\n  getUser(input: { idUser: 1 }) {\n    User { idUser }\n  }\n}';
    await authGateCheck('auth gate: gated query', gated);
    await authGateCheck('auth gate: allowlist bypass', piggyback);
}

async function authGateCheck(name, query) {
    await check('server', name, async () => {
        const { res, ms, body } = await graphql(query);
        const refused = res.status === 401 || (body?.errors || []).some(e => e.extensions?.code === 'UNAUTHENTICATED');
        if (refused)
            return record('server', name, 'PASS', `refused without a login (HTTP ${res.status})`, ms);
        const leaked = body?.data?.getUser?.User != null;
        if (!EXPECT_AUTH_GATE)
            return record('server', name, 'SKIP', `HTTP ${res.status}; auth gate not expected on this target (ACCEPT_AUTH_GATE=0)`, ms);
        record('server', name, 'FAIL', `HTTP ${res.status}: answered without a login${leaked ? ' (returned a user)' : ''}`, ms);
    });
}

// ---------------------------------------------------------------------------
// Session (authenticated, read-only)
// ---------------------------------------------------------------------------

const BROWSE_QUERY = `query getObjectChildren($input: GetObjectChildrenInput!) {
  getObjectChildren(input: $input) {
    success
    error
    entries { idSystemObject name objectType idObject metadata }
    cursorMark
    total
  }
}`;

function browseInput(overrides) {
    return {
        idRoots: [], objectTypes: [], objectsToDisplay: [], metadataColumns: HIERARCHY_COLUMNS, search: '',
        units: [], projects: [], has: [], missing: [], captureMethod: [], variantType: [], modelPurpose: [],
        modelFileType: [], dateCreatedFrom: null, dateCreatedTo: null, rows: 25, cursorMark: '', start: 0,
        showRetired: false, ...overrides,
    };
}

async function browse(overrides) {
    const { res, ms, body } = await graphql(BROWSE_QUERY, { input: browseInput(overrides) });
    const result = body?.data?.getObjectChildren;
    if (res.status !== 200 || !result || body.errors)
        throw new Error(`HTTP ${res.status} ${JSON.stringify(body?.errors || body).slice(0, 160)}`);
    if (!result.success)
        throw new Error(result.error || 'success=false');
    return { result, ms };
}

async function checkSession() {
    const email = process.env.ACCEPT_EMAIL;
    const password = process.env.ACCEPT_PASSWORD;
    if (!email || !password) {
        record('session', 'login', 'SKIP', 'ACCEPT_EMAIL / ACCEPT_PASSWORD not set: session and parity checks skipped');
        return;
    }

    let loggedIn = false;
    await check('session', 'login', async () => {
        const { res, ms } = await request(`${SERVER}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
        });
        const body = await readJSON(res);
        const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
        sessionCookie = setCookies.map(c => c.split(';')[0].trim()).join('; ');
        loggedIn = res.status === 200 && body?.success === true && !!sessionCookie;
        record('session', 'login', loggedIn ? 'PASS' : 'FAIL', `HTTP ${res.status}${loggedIn ? '' : ` ${body?.message || 'login refused'}`}`, ms);
    });
    if (!loggedIn)
        return;

    await check('session', 'current user', async () => {
        const { res, ms, body } = await graphql('query {\n  getCurrentUser {\n    User { idUser Name }\n  }\n}');
        const user = body?.data?.getCurrentUser?.User;
        record('session', 'current user', user ? 'PASS' : 'FAIL', user ? `idUser ${user.idUser}` : `HTTP ${res.status} no user in session`, ms);
    });

    // The index status endpoint answers signed-in users only.
    await check('session', 'solr index status', async () => {
        const { res, ms } = await request(`${SERVER}/solr/index/status`);
        record('session', 'solr index status', res.status === 200 ? 'PASS' : 'FAIL', `HTTP ${res.status}`, ms);
    });

    await check('session', 'repository browse', async () => {
        const first = await browse({});
        const { entries, total } = first.result;
        if (!entries.length)
            return record('session', 'repository browse', 'FAIL', `no entries (total ${total})`, first.ms);
        record('session', 'repository browse', 'PASS', `${entries.length} of ${total} top-level objects`, first.ms);
    });

    await check('session', 'repository paging', async () => {
        const first = await browse({ objectTypes: [OBJECT_TYPES.Subject] });
        const { entries, cursorMark, total } = first.result;
        if (entries.length < 25 || total <= 25)
            return record('session', 'repository paging', 'SKIP', 'fewer than two pages of subjects');
        const second = await browse({ objectTypes: [OBJECT_TYPES.Subject], cursorMark: cursorMark || '', start: 25 });
        const firstIds = new Set(entries.map(e => e.idSystemObject));
        const overlap = second.result.entries.filter(e => firstIds.has(e.idSystemObject)).length;
        const ok = second.result.entries.length > 0 && overlap === 0;
        record('session', 'repository paging', ok ? 'PASS' : 'FAIL', `subjects page 2: ${second.result.entries.length} entries, ${overlap} repeated from page 1`, second.ms);
    });

    const term = process.env.ACCEPT_SEARCH;
    if (term) {
        await check('session', 'repository search', async () => {
            const { result, ms } = await browse({ search: term });
            parity[`search:${term}`] = result.total ?? result.entries.length;
            record('session', 'repository search', result.entries.length ? 'PASS' : 'FAIL', `"${term}": ${result.total} results`, ms);
        });
    } else
        record('session', 'repository search', 'SKIP', 'ACCEPT_SEARCH not set');

    await check('parity', 'object totals', async () => {
        let slowest = 0;
        for (const [label, type] of Object.entries(OBJECT_TYPES)) {
            const { result, ms } = await browse({ objectTypes: [type], rows: 1 });
            parity[label] = result.total ?? 0;
            slowest = Math.max(slowest, ms);
        }
        const summary = Object.keys(OBJECT_TYPES).map(k => `${k} ${parity[k]}`).join(', ');
        record('parity', 'object totals', parity.Unit > 0 ? 'PASS' : 'FAIL', summary, slowest);
    });

    await checkSampleScene();

    await check('session', 'logout', async () => {
        const { res, ms } = await request(`${SERVER}/auth/logout`);
        record('session', 'logout', res.status < 400 ? 'PASS' : 'WARN', `HTTP ${res.status}`, ms);
    });
}

async function checkSampleScene() {
    let scene = null;
    await check('session', 'object details', async () => {
        const { result } = await browse({ objectTypes: [OBJECT_TYPES.Scene], rows: 1 });
        scene = result.entries[0];
        if (!scene)
            return record('session', 'object details', 'SKIP', 'no scenes visible to this login');
        const { res, ms, body } = await graphql(`query getSystemObjectDetails($input: GetSystemObjectDetailsInput!) {
  getSystemObjectDetails(input: $input) { idSystemObject name objectType allowed publishedState }
}`, { input: { idSystemObject: scene.idSystemObject } });
        const d = body?.data?.getSystemObjectDetails;
        const ok = d && d.idSystemObject === scene.idSystemObject && d.allowed;
        record('session', 'object details', ok ? 'PASS' : 'FAIL', ok ? `scene ${scene.idSystemObject} (${d.publishedState})` : `HTTP ${res.status} ${JSON.stringify(body?.errors || d).slice(0, 160)}`, ms);
    });
    if (!scene)
        return;

    let idAssetVersion = null;
    await check('session', 'asset grid', async () => {
        const { res, ms, body } = await graphql(`query getAssetDetailsForSystemObject($input: GetAssetDetailsForSystemObjectInput!) {
  getAssetDetailsForSystemObject(input: $input) { assetDetailRows }
}`, { input: { idSystemObject: scene.idSystemObject } });
        const rows = body?.data?.getAssetDetailsForSystemObject?.assetDetailRows || [];
        idAssetVersion = rows.find(r => r && r.idAssetVersion)?.idAssetVersion ?? null;
        record('session', 'asset grid', rows.length ? 'PASS' : 'FAIL', `HTTP ${res.status} ${rows.length} assets`, ms);
    });

    await check('session', 'asset download', async () => {
        if (!idAssetVersion)
            return record('session', 'asset download', 'SKIP', 'no asset version on the sample scene');
        const { res, ms, controller } = await request(`${SERVER}/download?idAssetVersion=${idAssetVersion}`);
        let bytes = 0;
        if (res.body) {
            const reader = res.body.getReader();
            const { value } = await reader.read();
            bytes = value ? value.byteLength : 0;
            controller.abort();
        }
        const ok = res.status === 200 && bytes > 0;
        record('session', 'asset download', ok ? 'PASS' : 'FAIL', `HTTP ${res.status} first chunk ${bytes} bytes (asset version ${idAssetVersion})`, ms);
    });

    // The scene document as Voyager loads it: the same parameters the viewer gets, read over WebDAV.
    await check('session', 'voyager document (webdav)', async () => {
        const params = await graphql(`query getVoyagerParams($input: GetVoyagerParamsInput!) {
  getVoyagerParams(input: $input) { path document }
}`, { input: { idSystemObject: scene.idSystemObject } });
        const v = params.body?.data?.getVoyagerParams;
        if (!v?.document)
            return record('session', 'voyager document (webdav)', 'FAIL', `no scene document (HTTP ${params.res.status})`, params.ms);
        const folder = (v.path || '').replace(/^\.(?=\/|$)/, '').replace(/^\/+|\/+$/g, '');
        const docPath = folder ? `${folder}/${v.document}` : v.document;
        const { res, ms } = await request(`${SERVER}/webdav/idSystemObject-${scene.idSystemObject}/${docPath}`);
        const doc = res.status === 200 ? await readJSON(res) : null;
        const ok = !!doc && typeof doc === 'object' && 'asset' in doc;
        record('session', 'voyager document (webdav)', ok ? 'PASS' : 'FAIL', `HTTP ${res.status} ${docPath}${ok ? '' : ' (not a Voyager scene document)'}`, ms);
    });
}

// ---------------------------------------------------------------------------
// Parity against a baseline run
// ---------------------------------------------------------------------------

function compareBaseline() {
    if (!args.baseline)
        return;
    let base;
    try {
        base = JSON.parse(fs.readFileSync(args.baseline, 'utf8'));
    } catch (e) {
        return record('parity', 'baseline', 'FAIL', `cannot read ${args.baseline}: ${errorText(e)}`);
    }
    const before = base.parity || {};
    const keys = Object.keys(before).filter(k => k in parity);
    if (!keys.length)
        return record('parity', 'baseline', 'FAIL', 'no comparable totals (run both sides with the same login)');
    for (const k of keys) {
        const a = before[k];
        const b = parity[k];
        const pct = a === 0 ? (b === 0 ? 0 : 100) : Math.abs(b - a) * 100 / a;
        const status = a === b ? 'PASS' : pct <= PARITY_TOLERANCE ? 'WARN' : 'FAIL';
        record('parity', `vs baseline: ${k}`, status, a === b ? `${b} (equal)` : `${b} here vs ${a} in baseline (${pct.toFixed(2)}%)`);
    }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

(async () => {
    await checkSite();
    await checkServer();
    await checkSession();
    compareBaseline();

    const count = s => results.filter(r => r.status === s).length;
    const fails = count('FAIL');
    const warns = count('WARN');
    const out = { site: SITE, server: SERVER, capturedAt: new Date().toISOString(), fails, warns, parity, checks: results };

    if (args.out)
        fs.writeFileSync(args.out, JSON.stringify(out, null, 2));

    if (args.json)
        console.log(JSON.stringify(out, null, 2));
    else {
        console.log(`\nPackrat acceptance @ ${SITE} (server ${SERVER})`);
        const order = ['site', 'server', 'session', 'parity'];
        const sorted = [...results].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
        let section = '';
        for (const r of sorted) {
            if (r.section !== section) {
                section = r.section;
                console.log(`\n== ${section} ==`);
            }
            const ms = r.ms >= 0 ? `${r.ms}ms` : '';
            console.log(`  [${r.status.padEnd(4)}] ${r.name.padEnd(30)} ${ms.padStart(7)}  ${r.detail}`);
        }
        console.log(`\n  ${count('PASS')} pass, ${warns} warn, ${fails} fail, ${count('SKIP')} skip${args.out ? `  (saved to ${args.out})` : ''}\n`);
    }
    process.exit(fails ? 2 : warns ? 1 : 0);
})();
