import { Readable } from 'stream';
import { inspectModelPackage, modelPackageIssuesMessage, ModelPackageInspection, ModelPackageSource,
    parseGltfReferences, parseMtlTextureReferences, readObjMaterialLibraries } from '../../utils/modelPackage';
import { isZipDebrisEntry } from '../../utils/IZip';

const GEOMETRY_EXTENSIONS: string[] = ['.obj', '.glb', '.gltf', '.ply', '.stl'];

function packageOf(contents: Record<string, string>): ModelPackageSource {
    return {
        files: Object.keys(contents),
        isGeometry: (fileName: string) => GEOMETRY_EXTENSIONS.some(extension => fileName.toLowerCase().endsWith(extension)),
        open: async (file: string) => (file in contents) ? Readable.from([Buffer.from(contents[file])]) : null,
    };
}

const kinds = (inspection: ModelPackageInspection): string[] => inspection.issues.map(issue => issue.kind);

describe('readObjMaterialLibraries', () => {
    test('finds mtllib statements anywhere in the file, including across chunk boundaries', async () => {
        const text: string = '# header\nmtllib first.mtl\nv 0 0 0\nv 1 1 1\n  mtllib second library.mtl\r\nf 1 2 3\n';
        const chunks: Buffer[] = [];
        for (let offset = 0; offset < text.length; offset += 7)
            chunks.push(Buffer.from(text.substring(offset, offset + 7)));

        expect(await readObjMaterialLibraries(Readable.from(chunks))).toEqual(['first.mtl', 'second library.mtl']);
    });

    test('ignores the word inside comments, names and other statements', async () => {
        const text: string = '# mtllib commented.mtl\no my_mtllib object\nusemtl mtllib\nmtllibrary x\n';
        expect(await readObjMaterialLibraries(Readable.from([Buffer.from(text)]))).toEqual([]);
    });

    test('reads a final statement that has no trailing newline', async () => {
        expect(await readObjMaterialLibraries(Readable.from([Buffer.from('v 0 0 0\nmtllib last.mtl')]))).toEqual(['last.mtl']);
    });
});

describe('parseMtlTextureReferences', () => {
    test('reads each texture with its material and statement', () => {
        const mtl: string = '# comment\nnewmtl body\nKd 1 1 1\nmap_Kd body_diffuse.png\nmap_Pm body_metal.png\n\nnewmtl base\nnorm base_normal.png\n';
        expect(parseMtlTextureReferences(mtl)).toEqual([
            { material: 'body', key: 'map_kd', reference: 'body_diffuse.png' },
            { material: 'body', key: 'map_pm', reference: 'body_metal.png' },
            { material: 'base', key: 'norm', reference: 'base_normal.png' },
        ]);
    });

    test('skips options and keeps file names that hold spaces', () => {
        const mtl: string = 'newmtl m\nmap_Bump -bm 0.5 bump map.png\nmap_Kd -o 0 0 -s 1 1 1 -clamp on my diffuse.png\nmap_Ks -mm 0 1 spec.png\n';
        expect(parseMtlTextureReferences(mtl).map(reference => reference.reference)).toEqual(['bump map.png', 'my diffuse.png', 'spec.png']);
    });

    test('ignores statements that are not textures', () => {
        expect(parseMtlTextureReferences('newmtl m\nKa 0 0 0\nillum 2\nd 1.0\n')).toEqual([]);
    });
});

describe('parseGltfReferences', () => {
    test('lists external buffers and images and skips embedded data', () => {
        const gltf: string = JSON.stringify({
            buffers: [{ uri: 'model.bin' }, { uri: 'data:application/octet-stream;base64,AAAA' }],
            images: [{ uri: 'textures/base%20color.png' }, { bufferView: 0 }],
        });
        expect(parseGltfReferences(gltf)).toEqual(['model.bin', 'textures/base color.png']);
    });

    test('returns null for a document that is not JSON', () => {
        expect(parseGltfReferences('not json')).toBeNull();
    });
});

describe('inspectModelPackage', () => {
    test('accepts an OBJ with its material library and textures', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'specimen.obj': 'mtllib specimen.mtl\nv 0 0 0\n',
            'specimen.mtl': 'newmtl skin\nmap_Kd specimen_diffuse.png\nmap_Pm specimen_metal.png\n',
            'specimen_diffuse.png': '',
            'specimen_metal.png': '',
        }));

        expect(inspection.issues).toEqual([]);
        expect(inspection.geometry).toBe('specimen.obj');
        expect(inspection.references).toEqual([
            { from: 'specimen.obj', reference: 'specimen.mtl', resolved: 'specimen.mtl', key: undefined, material: undefined },
            { from: 'specimen.mtl', reference: 'specimen_diffuse.png', resolved: 'specimen_diffuse.png', key: 'map_kd', material: 'skin' },
            { from: 'specimen.mtl', reference: 'specimen_metal.png', resolved: 'specimen_metal.png', key: 'map_pm', material: 'skin' },
        ]);
    });

    test('resolves references inside a wrapping folder and in subfolders', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'model/a.obj': 'mtllib a.mtl\n',
            'model/a.mtl': 'newmtl m\nmap_Kd textures\\a.png\n',
            'model/textures/a.png': '',
        }));
        expect(inspection.issues).toEqual([]);
    });

    test('accepts an OBJ without a material library, a self-contained GLB, and a library with no textures', async () => {
        expect((await inspectModelPackage(packageOf({ 'a.obj': 'v 0 0 0\n' }))).issues).toEqual([]);
        expect((await inspectModelPackage(packageOf({ 'a.glb': '' }))).issues).toEqual([]);
        expect((await inspectModelPackage(packageOf({ 'a.obj': 'mtllib a.mtl\n', 'a.mtl': 'newmtl m\nKd 1 1 1\n' }))).issues).toEqual([]);
    });

    test('a renamed OBJ whose mtllib still names the old library is rejected', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'final.obj': 'mtllib presentation.mtl\n',
            'final.mtl': 'newmtl m\nmap_Kd final.png\n',
            'final.png': '',
        }));

        expect(inspection.issues).toEqual([
            { kind: 'unresolved', file: 'final.obj', reference: 'presentation.mtl', presentAs: undefined },
            { kind: 'extra', file: 'final.mtl' },
            { kind: 'extra', file: 'final.png' },
        ]);
    });

    test('a texture named in the library but missing from the package is rejected', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.obj': 'mtllib a.mtl\n',
            'a.mtl': 'newmtl m\nmap_Kd a.tif\n',
            'a.png': '',
        }));
        expect(kinds(inspection)).toEqual(['unresolved', 'extra']);
    });

    test('a reference that differs only by case or folder reports the file it nearly matches', async () => {
        const byCase: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.obj': 'mtllib a.mtl\n', 'a.mtl': 'newmtl m\nmap_Kd Diffuse.PNG\n', 'diffuse.png': '',
        }));
        expect(byCase.issues[0]).toEqual({ kind: 'unresolved', file: 'a.mtl', reference: 'Diffuse.PNG', presentAs: 'diffuse.png' });

        const byFolder: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.obj': 'mtllib a.mtl\n', 'a.mtl': 'newmtl m\nmap_Kd diffuse.png\n', 'textures/diffuse.png': '',
        }));
        expect(byFolder.issues[0]).toEqual({ kind: 'unresolved', file: 'a.mtl', reference: 'diffuse.png', presentAs: 'textures/diffuse.png' });
    });

    test('absolute paths are rejected', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.obj': 'mtllib a.mtl\n',
            'a.mtl': 'newmtl m\nmap_Kd C:\\Users\\me\\a.png\nmap_Ks /home/me/b.png\n',
            'a.png': '',
        }));
        expect(inspection.issues).toEqual([
            { kind: 'absolutePath', file: 'a.mtl', reference: 'C:\\Users\\me\\a.png' },
            { kind: 'absolutePath', file: 'a.mtl', reference: '/home/me/b.png' },
            { kind: 'extra', file: 'a.png' },
        ]);
    });

    test('files the model does not reference are rejected', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.glb': '', 'notes.txt': '', 'preview.png': '',
        }));
        expect(inspection.issues).toEqual([{ kind: 'extra', file: 'notes.txt' }, { kind: 'extra', file: 'preview.png' }]);
    });

    test('a package needs exactly one model file', async () => {
        expect(kinds(await inspectModelPackage(packageOf({ 'a.mtl': '', 'a.png': '' })))).toEqual(['noGeometry']);

        const two: ModelPackageInspection = await inspectModelPackage(packageOf({ 'raw.obj': '', 'final.obj': '' }));
        expect(two.issues).toEqual([{ kind: 'multipleGeometry', files: ['raw.obj', 'final.obj'] }]);
        expect(two.geometry).toBeNull();
    });

    test('a single OBJ that names a material library is not a complete upload', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({ 'a.obj': 'mtllib a.mtl\n' }));
        expect(kinds(inspection)).toEqual(['unresolved']);
        expect(modelPackageIssuesMessage(inspection.issues, false)).toContain('together as one zip');
    });

    test('a glTF must include the buffers and images it names', async () => {
        const gltf: string = JSON.stringify({ buffers: [{ uri: 'a.bin' }], images: [{ uri: 'a.png' }] });
        expect((await inspectModelPackage(packageOf({ 'a.gltf': gltf, 'a.bin': '', 'a.png': '' }))).issues).toEqual([]);
        expect(kinds(await inspectModelPackage(packageOf({ 'a.gltf': gltf, 'a.bin': '' })))).toEqual(['unresolved']);
        expect(kinds(await inspectModelPackage(packageOf({ 'a.gltf': '{', 'a.bin': '' })))).toEqual(['unreadable', 'extra']);
    });

    test('formats that do not list their references accept textures but no other files', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({ 'a.ply': '', 'a.jpg': '', 'readme.txt': '' }));
        expect(inspection.unverified).toEqual(['a.jpg']);
        expect(inspection.issues).toEqual([{ kind: 'extra', file: 'readme.txt' }]);
    });

    test('a statement naming several libraries resolves each one', async () => {
        const inspection: ModelPackageInspection = await inspectModelPackage(packageOf({
            'a.obj': 'mtllib one.mtl two.mtl\n', 'one.mtl': '', 'two.mtl': '',
        }));
        expect(inspection.issues).toEqual([]);
        expect(inspection.references.map(reference => reference.resolved)).toEqual(['one.mtl', 'two.mtl']);
    });
});

describe('modelPackageIssuesMessage', () => {
    test('has a headline, a blank line, then one detail per line', () => {
        const message: string = modelPackageIssuesMessage([
            { kind: 'unresolved', file: 'model/a.obj', reference: 'old.mtl' },
            { kind: 'extra', file: 'model/notes.txt' },
        ], true);
        const [headline, details] = message.split('\n\n');

        expect(headline).toContain('exactly one model file');
        expect(details.split('\n')).toEqual([
            '\'a.obj\' references \'old.mtl\', which is not in the package.',
            '\'model/notes.txt\' is not used by the model. Remove it from the package.',
        ]);
    });
});

describe('isZipDebrisEntry', () => {
    test('recognizes files added by the operating system at any depth', () => {
        for (const entry of ['__MACOSX/', '__MACOSX/model/._a.obj', 'model/__MACOSX/x', '.DS_Store', 'model/.DS_Store',
            'model/._a.obj', 'Thumbs.db', 'textures/thumbs.db', 'model/desktop.ini'])
            expect(isZipDebrisEntry(entry)).toBe(true);
    });

    test('leaves package files alone', () => {
        for (const entry of ['model/a.obj', 'a.mtl', 'textures/', 'thumbs.png', 'my.ds_store.txt', 'a_.png'])
            expect(isZipDebrisEntry(entry)).toBe(false);
    });
});
