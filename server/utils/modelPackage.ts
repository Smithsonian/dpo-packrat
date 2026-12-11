import * as fs from 'fs-extra';
import * as path from 'path';
import { ZipFile } from './zipFile';
import * as H from './helpers';

/**
 * A master model package is one model file plus exactly the files that model references: the material
 * library an OBJ names and the textures that library lists, or the buffers and images a glTF names.
 * Every reference must resolve to a file in the package, and every file must be reached by a reference.
 */

export type ModelPackageIssueKind = 'noGeometry' | 'multipleGeometry' | 'unresolved' | 'absolutePath' | 'extra' | 'unreadable';

export interface ModelPackageIssue {
    kind: ModelPackageIssueKind;
    /** the file the issue is about: the referencing file, or the extra / unreadable file */
    file?: string;
    /** the reference as written in the referencing file */
    reference?: string;
    /** a packaged file the reference nearly matches (different case or folder) */
    presentAs?: string;
    /** every model file found, for multipleGeometry */
    files?: string[];
}

export interface ModelPackageReference {
    /** the file holding the reference */
    from: string;
    /** the reference as written */
    reference: string;
    /** the packaged file it resolves to */
    resolved: string;
    /** MTL statement naming a texture (e.g. map_Kd), lower-cased; absent for other references */
    key?: string;
    /** MTL material the texture belongs to */
    material?: string;
}

export interface ModelPackageInspection {
    /** the package's model file; null unless there is exactly one */
    geometry: string | null;
    references: ModelPackageReference[];
    /** files accepted without proof of use, because the model's format does not expose its references */
    unverified: string[];
    issues: ModelPackageIssue[];
}

export interface ModelPackageSource {
    /** package entries, using forward slashes */
    files: string[];
    isGeometry(fileName: string): boolean;
    open(file: string): Promise<NodeJS.ReadableStream | null>;
}

export interface MtlTextureReference {
    material: string;
    key: string;
    reference: string;
}

/** formats that carry everything in the one file */
const SELF_CONTAINED_EXTENSIONS: ReadonlySet<string> = new Set(['.glb', '.stl', '.usdz', '.ptx', '.pts']);
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp', '.tga', '.gif', '.exr', '.hdr', '.webp']);
const MTL_TEXTURE_KEYS: ReadonlySet<string> = new Set(['bump', 'disp', 'decal', 'refl', 'norm']);
/** number of arguments each MTL texture option takes; -o, -s and -t take one to three numbers */
const MTL_OPTION_ARGUMENTS: ReadonlyMap<string, number> = new Map([
    ['-blendu', 1], ['-blendv', 1], ['-boost', 1], ['-cc', 1], ['-clamp', 1], ['-imfchan', 1],
    ['-texres', 1], ['-type', 1], ['-bm', 1], ['-mm', 2],
]);
const MTL_VECTOR_OPTIONS: ReadonlySet<string> = new Set(['-o', '-s', '-t']);
const MAX_LINE_BYTES: number = 1024 * 1024;

/** The arguments of every mtllib statement in an OBJ. The file may be very large, so it is scanned as a stream. */
export async function readObjMaterialLibraries(stream: NodeJS.ReadableStream): Promise<string[]> {
    const libraries: string[] = [];
    const scan = (buffer: Buffer): void => {
        let position: number = 0;
        for (;;) {
            const found: number = buffer.indexOf('mtllib', position, 'latin1');
            if (found < 0)
                return;
            let before: number = found - 1;
            while (before >= 0 && (buffer[before] === 0x20 || buffer[before] === 0x09))
                before--;
            const atLineStart: boolean = before < 0 || buffer[before] === 0x0A || buffer[before] === 0x0D;
            const separator: number = buffer[found + 6];
            if (!atLineStart || (separator !== 0x20 && separator !== 0x09)) {
                position = found + 6;
                continue;
            }
            let end: number = buffer.indexOf(0x0A, found);
            if (end < 0)
                end = buffer.length;
            const argument: string = buffer.toString('utf8', found + 6, end).trim();
            if (argument)
                libraries.push(argument);
            position = end;
        }
    };

    let carry: Buffer = Buffer.alloc(0);
    for await (const chunk of stream) {
        const data: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const buffer: Buffer = carry.length > 0 ? Buffer.concat([carry, data]) : data;
        const lastNewline: number = buffer.lastIndexOf(0x0A);
        if (lastNewline < 0) {
            carry = buffer.length > MAX_LINE_BYTES ? Buffer.alloc(0) : Buffer.from(buffer);
            continue;
        }
        scan(buffer.subarray(0, lastNewline + 1));
        carry = Buffer.from(buffer.subarray(lastNewline + 1));
    }
    scan(carry);
    return libraries;
}

/** Every texture an MTL file names, with the material and statement that names it. */
export function parseMtlTextureReferences(text: string): MtlTextureReference[] {
    const references: MtlTextureReference[] = [];
    let material: string = '';
    for (const rawLine of text.split(/\r?\n/)) {
        const line: string = rawLine.trim();
        if (!line || line.startsWith('#'))
            continue;
        const keyEnd: number = line.search(/\s/);
        if (keyEnd < 0)
            continue;
        const key: string = line.substring(0, keyEnd).toLowerCase();
        let rest: string = line.substring(keyEnd).trim();
        if (key === 'newmtl') {
            material = rest;
            continue;
        }
        if (!key.startsWith('map_') && !MTL_TEXTURE_KEYS.has(key))
            continue;

        // drop leading options (e.g. "-bm 1.0", "-o 0 0 0"); what remains is the file name, which may hold spaces
        while (rest.startsWith('-')) {
            const tokens: string[] = rest.split(/\s+/);
            const option: string = tokens[0].toLowerCase();
            let consumed: number = 1;
            if (MTL_VECTOR_OPTIONS.has(option)) {
                while (consumed < 4 && consumed < tokens.length && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(tokens[consumed]))
                    consumed++;
            } else
                consumed += MTL_OPTION_ARGUMENTS.get(option) ?? 1;
            rest = tokens.slice(consumed).join(' ');
        }
        if (rest)
            references.push({ material, key, reference: rest });
    }
    return references;
}

/** The external files a glTF document names; embedded data URIs are skipped. Null when the document is not valid JSON. */
export function parseGltfReferences(text: string): string[] | null {
    let document: { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] };
    try {
        document = JSON.parse(text);
    } catch {
        return null;
    }
    if (!document || typeof document !== 'object')
        return null;

    const references: string[] = [];
    for (const entry of [...(Array.isArray(document.buffers) ? document.buffers : []), ...(Array.isArray(document.images) ? document.images : [])]) {
        const uri: unknown = entry?.uri;
        if (typeof uri !== 'string' || !uri || uri.toLowerCase().startsWith('data:'))
            continue;
        try {
            references.push(decodeURIComponent(uri));
        } catch {
            references.push(uri);
        }
    }
    return references;
}

function isAbsoluteReference(reference: string): boolean {
    return /^([a-zA-Z]:|[\\/])/.test(reference) || /^[a-z][a-z0-9+.-]*:\/\//i.test(reference);
}

function cleanReference(reference: string): string {
    return reference.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
}

async function readText(source: ModelPackageSource, file: string): Promise<string | null> {
    const stream: NodeJS.ReadableStream | null = await source.open(file);
    if (!stream)
        return null;
    const buffer: Buffer | null = await H.Helpers.readFileFromStream(stream);
    return buffer ? buffer.toString('utf8') : null;
}

export async function inspectModelPackage(source: ModelPackageSource): Promise<ModelPackageInspection> {
    const files: string[] = source.files;
    const result: ModelPackageInspection = { geometry: null, references: [], unverified: [], issues: [] };

    const geometryFiles: string[] = files.filter(file => source.isGeometry(file));
    if (geometryFiles.length === 0) {
        result.issues.push({ kind: 'noGeometry' });
        return result;
    }
    if (geometryFiles.length > 1) {
        result.issues.push({ kind: 'multipleGeometry', files: geometryFiles });
        return result;
    }
    const geometry: string = geometryFiles[0];
    result.geometry = geometry;

    const exact: Set<string> = new Set(files);
    const byLowerPath: Map<string, string> = new Map();
    const byLowerName: Map<string, string> = new Map();
    for (const file of files) {
        if (!byLowerPath.has(file.toLowerCase()))
            byLowerPath.set(file.toLowerCase(), file);
        const name: string = path.posix.basename(file).toLowerCase();
        if (!byLowerName.has(name))
            byLowerName.set(name, file);
    }
    const used: Set<string> = new Set([geometry]);

    // resolves a reference against the folder of the file that holds it; records an issue when it does not resolve
    const resolve = (from: string, written: string, report: boolean): string | null => {
        const reference: string = cleanReference(written);
        if (isAbsoluteReference(reference)) {
            if (report)
                result.issues.push({ kind: 'absolutePath', file: from, reference });
            return null;
        }
        const target: string = path.posix.normalize(path.posix.join(path.posix.dirname(from), reference.replace(/\\/g, '/')));
        if (exact.has(target))
            return target;
        if (report) {
            const presentAs: string | undefined = byLowerPath.get(target.toLowerCase()) ?? byLowerName.get(path.posix.basename(target).toLowerCase());
            result.issues.push({ kind: 'unresolved', file: from, reference, presentAs });
        }
        return null;
    };
    const record = (from: string, reference: string, resolved: string, key?: string, material?: string): void => {
        used.add(resolved);
        result.references.push({ from, reference, resolved, key, material });
    };

    const extension: string = path.extname(geometry).toLowerCase();
    if (extension === '.obj') {
        const stream: NodeJS.ReadableStream | null = await source.open(geometry);
        if (!stream)
            result.issues.push({ kind: 'unreadable', file: geometry });
        const libraries: string[] = [];
        for (const argument of stream ? await readObjMaterialLibraries(stream) : []) {
            // a statement names one library whose name may hold spaces, or several separated by spaces
            const whole: string | null = resolve(geometry, argument, false);
            const parts: string[] = argument.split(/\s+/);
            if (whole) {
                record(geometry, cleanReference(argument), whole);
                libraries.push(whole);
            } else if (parts.length > 1 && parts.every(part => resolve(geometry, part, false))) {
                for (const part of parts) {
                    const resolved: string = resolve(geometry, part, false)!;
                    record(geometry, cleanReference(part), resolved);
                    libraries.push(resolved);
                }
            } else
                resolve(geometry, argument, true);
        }

        for (const library of new Set(libraries)) {
            const text: string | null = await readText(source, library);
            if (text === null) {
                result.issues.push({ kind: 'unreadable', file: library });
                continue;
            }
            for (const texture of parseMtlTextureReferences(text)) {
                const resolved: string | null = resolve(library, texture.reference, true);
                if (resolved)
                    record(library, cleanReference(texture.reference), resolved, texture.key, texture.material);
            }
        }
    } else if (extension === '.gltf') {
        const text: string | null = await readText(source, geometry);
        const references: string[] | null = text === null ? null : parseGltfReferences(text);
        if (references === null)
            result.issues.push({ kind: 'unreadable', file: geometry });
        for (const reference of references ?? []) {
            const resolved: string | null = resolve(geometry, reference, true);
            if (resolved)
                record(geometry, reference, resolved);
        }
    } else if (!SELF_CONTAINED_EXTENSIONS.has(extension)) {
        // this format does not expose its references, so texture files are accepted alongside it
        for (const file of files) {
            if (!used.has(file) && IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) {
                used.add(file);
                result.unverified.push(file);
            }
        }
    }

    for (const file of files) {
        if (!used.has(file))
            result.issues.push({ kind: 'extra', file });
    }
    return result;
}

/** Inspects an uploaded model held in staging: the entries of a zip, or the single file. Null when a zip cannot be read. */
export async function inspectStagedModelPackage(stagingPath: string, fileName: string,
    isGeometry: (fileName: string) => boolean): Promise<ModelPackageInspection | null> {
    if (path.extname(fileName).toLowerCase() !== '.zip') {
        return inspectModelPackage({
            files: [fileName],
            isGeometry,
            open: async () => fs.createReadStream(stagingPath),
        });
    }

    const zip: ZipFile = new ZipFile(stagingPath);
    const zipRes: H.IOResults = await zip.load();
    if (!zipRes.success)
        return null;
    try {
        return await inspectModelPackage({
            files: await zip.getJustFiles(null),
            isGeometry,
            open: (file: string) => zip.streamContent(file),
        });
    } finally {
        await zip.close();
    }
}

function describeIssue(issue: ModelPackageIssue): string {
    const name = (file: string | undefined): string => `'${path.posix.basename(file ?? '')}'`;
    switch (issue.kind) {
        case 'noGeometry':
            return 'No model file was found.';
        case 'multipleGeometry':
            return `More than one model file was found: ${(issue.files ?? []).map(name).join(', ')}. Upload one model per package.`;
        case 'unresolved':
            return `${name(issue.file)} references '${issue.reference}', which is not in the package`
                + (issue.presentAs ? ` (found '${issue.presentAs}'; names and folders must match exactly).` : '.');
        case 'absolutePath':
            return `${name(issue.file)} references '${issue.reference}' by a full path. Use the file name only.`;
        case 'extra':
            return `'${issue.file}' is not used by the model. Remove it from the package.`;
        case 'unreadable':
            return `${name(issue.file)} could not be read.`;
    }
}

/**
 * User-facing rejection for a package with issues: a headline, a blank line, then one detail per line.
 * The client shows the headline as the toast and the remainder in its "Details" disclosure.
 */
export function modelPackageIssuesMessage(issues: ModelPackageIssue[], isZip: boolean): string {
    const headline: string = 'This upload is not a complete master model. '
        + 'It must hold exactly one model file and only the files that model references.';
    const details: string[] = issues.map(describeIssue);
    if (!isZip && issues.some(issue => issue.kind === 'unresolved'))
        details.push('Upload the model and the files it references together as one zip.');
    return `${headline}\n\n${details.join('\n')}`;
}
