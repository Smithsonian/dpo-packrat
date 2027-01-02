import * as DBAPI from '../../../db';

const ID_MODEL: number = 5;
const ID_SYSTEM_OBJECT: number = 50;
const ID_SYSTEM_OBJECT_VERSION: number = 900;

const AV = (idAsset: number, idAssetVersion: number, FileName: string): DBAPI.AssetVersion =>
    ({ idAsset, idAssetVersion, FileName } as DBAPI.AssetVersion);

// a model first ingested as raw_clean.*, then updated by a package holding only final.*
const rawObj = AV(1, 11, 'specimen-raw_clean.obj');
const rawMtl = AV(2, 12, 'specimen-raw_clean.mtl');
const oldTexture = AV(3, 13, 'specimen-final.tif');
const finalObj = AV(4, 24, 'specimen-final.obj');
const finalMtl = AV(5, 25, 'specimen-final.mtl');
const finalTexture = AV(6, 26, 'specimen-final.png');
const everyOwnedVersion: DBAPI.AssetVersion[] = [rawObj, rawMtl, oldTexture, finalObj, finalMtl, finalTexture];
const latestPackage: DBAPI.AssetVersion[] = [finalObj, finalMtl, finalTexture];

function mockModel(latestVersion: DBAPI.SystemObjectVersion | null, versionAssets: DBAPI.AssetVersion[] | null): void {
    jest.spyOn(DBAPI.Model, 'fetch').mockResolvedValue({
        idModel: ID_MODEL,
        fetchSystemObject: async () => ({ idSystemObject: ID_SYSTEM_OBJECT } as DBAPI.SystemObject),
    } as unknown as DBAPI.Model);
    jest.spyOn(DBAPI.ModelObject, 'fetchFromModel').mockResolvedValue([]);
    jest.spyOn(DBAPI.ModelMaterial, 'fetchFromModelObjects').mockResolvedValue([]);
    jest.spyOn(DBAPI.ModelMaterialChannel, 'fetchFromModelMaterials').mockResolvedValue([]);
    jest.spyOn(DBAPI.ModelMaterialUVMap, 'fetchFromModel').mockResolvedValue([]);
    jest.spyOn(DBAPI.ModelMaterialUVMap, 'fetchFromAsset').mockResolvedValue([]);
    jest.spyOn(DBAPI.ModelObjectModelMaterialXref, 'fetchFromModelObjects').mockResolvedValue([]);
    jest.spyOn(DBAPI.Asset, 'fetch').mockImplementation(async (idAsset: number) =>
        ({ idAsset, FileName: everyOwnedVersion.find(av => av.idAsset === idAsset)?.FileName } as DBAPI.Asset));

    jest.spyOn(DBAPI.SystemObjectVersion, 'fetchLatestFromSystemObject').mockResolvedValue(latestVersion);
    jest.spyOn(DBAPI.AssetVersion, 'fetchFromSystemObjectVersion').mockResolvedValue(versionAssets);
    jest.spyOn(DBAPI.AssetVersion, 'fetchFromSystemObject').mockResolvedValue(everyOwnedVersion);
}

describe('DB Composite: ModelConstellation.fetch ModelAssets', () => {
    afterEach(() => jest.restoreAllMocks());

    test('holds only the files of the latest version, not every file the model owns', async () => {
        mockModel({ idSystemObjectVersion: ID_SYSTEM_OBJECT_VERSION } as DBAPI.SystemObjectVersion, latestPackage);

        const constellation: DBAPI.ModelConstellation | null = await DBAPI.ModelConstellation.fetch(ID_MODEL);
        const names: string[] = (constellation?.ModelAssets ?? []).map(modelAsset => modelAsset.AssetName);

        expect(names).toEqual(['specimen-final.obj', 'specimen-final.mtl', 'specimen-final.png']);
        expect(DBAPI.AssetVersion.fetchFromSystemObjectVersion).toHaveBeenCalledWith(ID_SYSTEM_OBJECT_VERSION);
        // exactly one geometry file remains for scene generation to select
        expect(names.filter(name => name.endsWith('.obj'))).toHaveLength(1);
    });

    test('falls back to every owned file when the model has no version', async () => {
        mockModel(null, null);

        const constellation: DBAPI.ModelConstellation | null = await DBAPI.ModelConstellation.fetch(ID_MODEL);

        expect((constellation?.ModelAssets ?? []).map(modelAsset => modelAsset.AssetVersion)).toEqual(everyOwnedVersion);
        expect(DBAPI.AssetVersion.fetchFromSystemObjectVersion).not.toHaveBeenCalled();
    });

    test('falls back to every owned file when the latest version lists no files', async () => {
        mockModel({ idSystemObjectVersion: ID_SYSTEM_OBJECT_VERSION } as DBAPI.SystemObjectVersion, null);

        const constellation: DBAPI.ModelConstellation | null = await DBAPI.ModelConstellation.fetch(ID_MODEL);

        expect(constellation?.ModelAssets).toHaveLength(everyOwnedVersion.length);
    });
});
