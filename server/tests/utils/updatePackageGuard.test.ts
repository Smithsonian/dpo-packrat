import { findModelUpdateNameMismatches, ModelRoleFile, modelUpdateNameMismatchMessage, packageHasSceneFile,
    sceneUpdateModelOnlyMessage } from '../../utils/updatePackageGuard';

const geometry = (fileName: string): ModelRoleFile => ({ fileName, role: 'geometry' });
const material = (fileName: string): ModelRoleFile => ({ fileName, role: 'material' });

describe('packageHasSceneFile', () => {
    test('detects a scene descriptor regardless of case or folder', () => {
        expect(packageHasSceneFile(['scene/Model.SVX.JSON', 'model.glb'])).toBe(true);
    });

    test('a model-only package has no scene file', () => {
        expect(packageHasSceneFile(['model.obj', 'model.mtl', 'model_diffuse.png'])).toBe(false);
    });
});

describe('findModelUpdateNameMismatches', () => {
    const current: ModelRoleFile[] = [geometry('USNM-raw_clean.obj'), material('USNM-raw_clean.mtl')];

    test('matching names pass', () => {
        expect(findModelUpdateNameMismatches([geometry('USNM-raw_clean.obj'), material('USNM-raw_clean.mtl')], current)).toEqual([]);
    });

    test('names are compared by basename, ignoring folders in the package', () => {
        expect(findModelUpdateNameMismatches([geometry('wrapper/USNM-raw_clean.obj')], current)).toEqual([]);
    });

    test('renamed geometry and material are both reported', () => {
        expect(findModelUpdateNameMismatches([geometry('USNM_presentation.obj'), material('USNM_presentation.mtl')], current)).toEqual([
            { role: 'geometry', uploaded: 'USNM_presentation.obj', current: ['USNM-raw_clean.obj'] },
            { role: 'material', uploaded: 'USNM_presentation.mtl', current: ['USNM-raw_clean.mtl'] },
        ]);
    });

    test('a case-only difference is a mismatch', () => {
        expect(findModelUpdateNameMismatches([geometry('usnm-raw_clean.obj')], current)).toHaveLength(1);
    });

    test('an extra geometry file next to the matching one is reported', () => {
        expect(findModelUpdateNameMismatches([geometry('USNM-raw_clean.obj'), geometry('USNM-extra.obj')], current))
            .toEqual([{ role: 'geometry', uploaded: 'USNM-extra.obj', current: ['USNM-raw_clean.obj'] }]);
    });

    test('a role the model has no current file for is not checked', () => {
        expect(findModelUpdateNameMismatches([geometry('USNM-raw_clean.obj'), material('new.mtl')], [geometry('USNM-raw_clean.obj')])).toEqual([]);
    });
});

describe('messages', () => {
    test('model-only scene update points to the model details page', () => {
        const message: string = sceneUpdateModelOnlyMessage(['https://packrat.example/repository/details/119825']);
        const [headline, details] = message.split('\n\n');
        expect(headline).toContain('Add Version on the model\'s details page');
        expect(details).toBe('Model: https://packrat.example/repository/details/119825');
    });

    test('model-only scene update without a known model has only a headline', () => {
        expect(sceneUpdateModelOnlyMessage([])).not.toContain('\n');
    });

    test('name mismatch message lists one file per line with the current names', () => {
        const message: string = modelUpdateNameMismatchMessage([
            { role: 'geometry', uploaded: 'a.obj', current: ['b.obj'] },
            { role: 'material', uploaded: 'a.mtl', current: ['b.mtl', 'c.mtl'] },
        ]);
        expect(message.split('\n\n')[1].split('\n')).toEqual([
            'Geometry \'a.obj\' (current: \'b.obj\')',
            'Material (.mtl) \'a.mtl\' (current: \'b.mtl\', \'c.mtl\')',
        ]);
    });
});
