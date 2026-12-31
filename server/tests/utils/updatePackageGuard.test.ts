import { packageHasSceneFile, sceneUpdateModelOnlyMessage } from '../../utils/updatePackageGuard';

describe('packageHasSceneFile', () => {
    test('detects a scene descriptor regardless of case or folder', () => {
        expect(packageHasSceneFile(['scene/Model.SVX.JSON', 'model.glb'])).toBe(true);
    });

    test('a model-only package has no scene file', () => {
        expect(packageHasSceneFile(['model.obj', 'model.mtl', 'model_diffuse.png'])).toBe(false);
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
});
