import { HttpServer } from '../../../http';
import request from 'supertest';
import { Express } from 'express';
import * as DBAPI from '../../../db';
import * as STORE from '../../../storage/interface';
import { Authorization } from '../../../auth/Authorization';
import * as CACHE from '../../../cache';
import * as COMMON from '@dpo-packrat/common';
import * as UTIL from '../../db/api';
import { expectLogErrors } from '../../logGate';

// WebDAV saves (Voyager Story) over real HTTP: the PUT status must reflect whether Packrat actually ingested
// the new asset version, and a save rejected before its content is read must still get a response.
// The storage ingest and the per-object access decision are mocked; routing, login, the WebDAV server and the
// write-stream handling are real.
describe('WebDAV save (PUT) outcome over HTTP', () => {
    let app: Express;
    let agent: ReturnType<typeof request.agent>;
    let idSystemObject: number;

    beforeAll(async () => {
        const httpServer: HttpServer | null = await HttpServer.getInstance();
        if (!httpServer)
            throw new Error('HttpServer.getInstance() returned null');
        app = httpServer.app;

        // Local auth treats password === email, so a fresh active user can log in through /auth/login.
        const email: string = `webdav-save-${Date.now()}@si.edu`;
        const user = new DBAPI.User({
            Name: 'WebDAV Save Test', EmailAddress: email, SecurityID: 'SECURITY_ID',
            Active: true, DateActivated: new Date(), DateDisabled: null,
            WorkflowNotificationTime: new Date(), EmailSettings: 0, idUser: 0, SlackID: '',
        });
        expect(await user.create()).toBe(true);
        agent = request.agent(app);
        await agent.post('/auth/login').send({ email, password: email }).expect(200);

        const unit = new DBAPI.Unit({ idUnit: 0, Name: `WebDAV Save Unit ${Date.now()}`, Abbreviation: 'WDS', ARKPrefix: null });
        expect(await unit.create()).toBe(true);
        const SO: DBAPI.SystemObject | null = await unit.fetchSystemObject();
        if (!SO)
            throw new Error('unit has no SystemObject');
        idSystemObject = SO.idSystemObject;

        // Voyager saves target an object that already has assets (the scene); give the unit one
        const vocabulary = await CACHE.VocabularyCache.vocabularyByEnum(COMMON.eVocabularyID.eAssetAssetTypeOther);
        const asset = await UTIL.createAssetTest({ FileName: 'existing.txt', idAssetGroup: null, idVAssetType: vocabulary!.idVocabulary,
            idSystemObject, StorageKey: UTIL.randomStorageKey('/'), idAsset: 0 });
        await UTIL.createAssetVersionTest({ idAsset: asset.idAsset, idUserCreator: user.idUser, DateCreated: UTIL.nowCleansed(), StorageHash: 'hash',
            StorageSize: BigInt(4), idAssetVersion: 0, Ingested: true, BulkIngest: false, FileName: 'existing.txt', StorageKeyStaging: '',
            idSOAttachment: null, FilePath: '', Comment: 'WebDAV save test', Version: 0 });
    });

    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => { await HttpServer.shutdown(); });

    const put = (fileName: string) =>
        agent.put(`/webdav/idSystemObject-${idSystemObject}/${fileName}`)
            .set('Content-Type', 'application/octet-stream')
            .send(Buffer.from('{"asset":{"version":"1.0"}}'))
            .timeout(20000);

    test('a save whose ingest fails returns 500, not 200', async () => {
        expectLogErrors('HTTP.Route.WebDAV');
        jest.spyOn(Authorization, 'canAccessSystemObject').mockResolvedValue(true);
        const ingest = jest.spyOn(STORE.AssetStorageAdapter, 'ingestStreamOrFile')
            .mockResolvedValue({ success: false, error: 'simulated storage failure' } as STORE.IngestAssetResult);

        const res = await put(`fail-${Date.now()}.svx.json`);
        expect(ingest).toHaveBeenCalledTimes(1);
        expect(res.status).toBe(500);
    });

    test('a save whose ingest succeeds returns 200', async () => {
        const assetVersion = { DateCreated: new Date(), StorageSize: BigInt(27), StorageHash: 'hash-ok' } as unknown as DBAPI.AssetVersion;
        jest.spyOn(Authorization, 'canAccessSystemObject').mockResolvedValue(true);
        const ingest = jest.spyOn(STORE.AssetStorageAdapter, 'ingestStreamOrFile')
            .mockResolvedValue({ success: true, assetVersions: [assetVersion] } as unknown as STORE.IngestAssetResult);

        const res = await put(`ok-${Date.now()}.svx.json`);
        expect(ingest).toHaveBeenCalledTimes(1);
        expect(res.status).toBe(200);
    });

    test('a save rejected before reading its content gets a response (403 when access is denied)', async () => {
        expectLogErrors('HTTP.Route.WebDAV');
        jest.spyOn(Authorization, 'canAccessSystemObject').mockResolvedValue(false);
        const ingest = jest.spyOn(STORE.AssetStorageAdapter, 'ingestStreamOrFile');

        const res = await put(`denied-${Date.now()}.svx.json`);
        expect(res.status).toBe(403);
        expect(ingest).not.toHaveBeenCalled();
    });
});
