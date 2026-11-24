#!/usr/bin/env node
/* eslint-disable */
'use strict';

/**
 * sharp WebP smoke — exercises the native libvips + libwebp path (the CVE-2023-4863 surface)
 * so a sharp bump is proven before promotion. Create → PNG encode → decode → resize →
 * WebP encode → WebP decode. Exits 1 on any failure.
 *
 * Run from repo root: node conf/scripts/soak/sharp-smoke.js
 */

const sharp = require('sharp');

(async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 150, b: 200 } } })
        .png().toBuffer();
    const webp = await sharp(png).resize(32, 32).webp({ quality: 80 }).toBuffer();
    const meta = await sharp(webp).metadata();
    const versions = sharp.versions || {};
    console.log('sharp ' + (versions.sharp || require('sharp/package.json').version) + ', libvips ' + (versions.vips || '?'));
    console.log('webp out: ' + webp.length + ' bytes, ' + meta.format + ' ' + meta.width + 'x' + meta.height);
    if (meta.format !== 'webp' || meta.width !== 32) throw new Error('unexpected webp metadata');
    console.log('SHARP SMOKE OK');
})().catch((e) => { console.error('SHARP SMOKE FAIL: ' + (e && e.message || e)); process.exit(1); });
