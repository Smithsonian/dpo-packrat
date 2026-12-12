import { modelFileRole, ModelPlanFile, ModelTextureSlot, ModelUpdateChange, normalizeTextureChannel, planModelUpdate,
    textureChannelFromMtlKey } from '../../utils/modelUpdatePlan';

const isGeometry = (fileName: string): boolean => /\.(obj|glb|ply)$/i.test(fileName);
const slot = (material: string, channel: string): ModelTextureSlot => ({ material, channel });
const file = (name: string, slots: ModelTextureSlot[] = []): ModelPlanFile => ({ name, role: modelFileRole(name, isGeometry), slots });

// file content is modeled by the name alone unless a test says otherwise
const sameContent = async (): Promise<boolean> => true;
const differentContent = async (): Promise<boolean> => false;

const summarize = (changes: ModelUpdateChange[]): string[] =>
    changes.map(change => `${change.kind}: ${change.current?.name ?? '-'} -> ${change.uploaded?.name ?? '-'}`);

describe('modelFileRole', () => {
    test('classifies model files, material libraries, textures and everything else', () => {
        expect(modelFileRole('a.obj', isGeometry)).toBe('geometry');
        expect(modelFileRole('a.MTL', isGeometry)).toBe('material');
        expect(modelFileRole('a.png', isGeometry)).toBe('texture');
        expect(modelFileRole('a.bin', isGeometry)).toBe('other');
    });
});

describe('texture channels', () => {
    test('MTL statements map to channel names', () => {
        expect(textureChannelFromMtlKey('map_Kd')).toBe('diffuse');
        expect(textureChannelFromMtlKey('map_pm')).toBe('metalness');
        expect(textureChannelFromMtlKey('map_custom')).toBe('map_custom');
    });

    test('bump and normal, ambient and occlusion pair as the same channel', () => {
        expect(normalizeTextureChannel('Bump')).toBe(normalizeTextureChannel('Normal'));
        expect(normalizeTextureChannel('Ambient')).toBe(normalizeTextureChannel('Occlusion'));
        expect(normalizeTextureChannel(' Diffuse ')).toBe('diffuse');
    });
});

describe('planModelUpdate', () => {
    test('files that keep their name are updated or unchanged by content', async () => {
        const current: ModelPlanFile[] = [file('a.obj'), file('a.mtl'), file('a.png')];
        const uploaded: ModelPlanFile[] = [file('a.obj'), file('a.mtl'), file('a.png')];

        expect(summarize(await planModelUpdate(current, uploaded, differentContent)))
            .toEqual(['updated: a.obj -> a.obj', 'updated: a.mtl -> a.mtl', 'updated: a.png -> a.png']);
        expect(summarize(await planModelUpdate(current, uploaded, sameContent)))
            .toEqual(['unchanged: a.obj -> a.obj', 'unchanged: a.mtl -> a.mtl', 'unchanged: a.png -> a.png']);
    });

    test('a fully renamed package replaces each file with the one of the same role and channel', async () => {
        const current: ModelPlanFile[] = [file('raw.obj'), file('raw.mtl'),
            file('a.tif', [slot('skin', 'Diffuse')]), file('b.tif', [slot('skin', 'Metalness')])];
        const uploaded: ModelPlanFile[] = [file('final.obj'), file('final.mtl'),
            file('y.png', [slot('skin', 'metalness')]), file('x.png', [slot('skin', 'diffuse')])];

        expect(summarize(await planModelUpdate(current, uploaded, differentContent))).toEqual([
            'replaced: raw.obj -> final.obj',
            'replaced: raw.mtl -> final.mtl',
            'replaced: a.tif -> x.png',
            'replaced: b.tif -> y.png',
        ]);
    });

    test('a texture the new package drops is removed, and one it introduces is added', async () => {
        const current: ModelPlanFile[] = [file('a.obj'), file('d.tif', [slot('m', 'Diffuse')]), file('metal.tif', [slot('m', 'Metalness')])];

        const dropped: ModelPlanFile[] = [file('a.obj'), file('d.png', [slot('m', 'diffuse')])];
        expect(summarize(await planModelUpdate(current, dropped, sameContent)))
            .toEqual(['unchanged: a.obj -> a.obj', 'replaced: d.tif -> d.png', 'removed: metal.tif -> -']);

        const introduced: ModelPlanFile[] = [file('a.obj'), file('d.tif', [slot('m', 'diffuse')]),
            file('metal.tif', [slot('m', 'metalness')]), file('n.png', [slot('m', 'normal')])];
        expect(summarize(await planModelUpdate(current, introduced, sameContent)))
            .toEqual(['unchanged: a.obj -> a.obj', 'added: - -> n.png', 'unchanged: d.tif -> d.tif', 'unchanged: metal.tif -> metal.tif']);
    });

    test('textures pair by channel alone when the material was renamed', async () => {
        const current: ModelPlanFile[] = [file('d.tif', [slot('old', 'Diffuse')]), file('n.tif', [slot('old', 'Normal')])];
        const uploaded: ModelPlanFile[] = [file('n.png', [slot('new', 'bump')]), file('d.png', [slot('new', 'diffuse')])];

        expect(summarize(await planModelUpdate(current, uploaded, differentContent)))
            .toEqual(['replaced: d.tif -> d.png', 'replaced: n.tif -> n.png']);
    });

    test('a lone texture on each side pairs even when its channel is unknown', async () => {
        expect(summarize(await planModelUpdate([file('a.ply'), file('a.jpg')], [file('b.ply'), file('b.png')], differentContent)))
            .toEqual(['replaced: a.ply -> b.ply', 'replaced: a.jpg -> b.png']);
    });

    test('textures that cannot be told apart are added and removed rather than guessed', async () => {
        const current: ModelPlanFile[] = [file('a.tif'), file('b.tif')];
        const uploaded: ModelPlanFile[] = [file('x.png'), file('y.png')];

        expect(summarize(await planModelUpdate(current, uploaded, differentContent)))
            .toEqual(['added: - -> x.png', 'added: - -> y.png', 'removed: a.tif -> -', 'removed: b.tif -> -']);
    });

    test('a self-contained file replaces the model file and removes the rest', async () => {
        const current: ModelPlanFile[] = [file('a.obj'), file('a.mtl'), file('a.png', [slot('m', 'Diffuse')])];

        expect(summarize(await planModelUpdate(current, [file('b.glb')], differentContent)))
            .toEqual(['replaced: a.obj -> b.glb', 'removed: a.mtl -> -', 'removed: a.png -> -']);
    });

    test('the same name under a different role is not a match', async () => {
        // ingest matches on file name and asset type, so a model file never continues as a texture
        const current: ModelPlanFile[] = [{ name: 'shared', role: 'geometry', slots: [] }];
        const uploaded: ModelPlanFile[] = [{ name: 'shared', role: 'texture', slots: [] }];

        expect(summarize(await planModelUpdate(current, uploaded, sameContent)))
            .toEqual(['removed: shared -> -', 'added: - -> shared']);
    });
});
