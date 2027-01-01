import * as STORE from '../../../storage/interface/';
import * as DBAPI from '../../../db';

describe('AssetStorageAdapter.getAssetVersionContents for files that are not archives', () => {
    test('a single non-zip file is reported as itself without being opened as a zip', async () => {
        const crackSpy = jest.spyOn(STORE.AssetStorageAdapter, 'crackAsset');
        const assetVersion = { idAssetVersion: 7, FileName: 'Test - Curator\'s Model.obj', BulkIngest: false } as unknown as DBAPI.AssetVersion;

        const contents = await STORE.AssetStorageAdapter.getAssetVersionContents(assetVersion);

        expect(contents).toEqual({ idAssetVersion: 7, folders: [], all: ['Test - Curator\'s Model.obj'] });
        expect(crackSpy).not.toHaveBeenCalled();
        crackSpy.mockRestore();
    });
});
