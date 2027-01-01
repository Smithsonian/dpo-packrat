import { HttpServer } from '../../http';
import request from 'supertest';
import { Express } from 'express';
import * as DBAPI from '../../db';
import * as CACHE from '../../cache';
import * as COMMON from '@dpo-packrat/common';
import { expectLogErrors } from '../logGate';

// Real multipart uploads over HTTP: Express → graphql-upload (busboy) → Apollo → uploadAsset resolver,
// sent the way the client's upload XHR sends them (GraphQL multipart request spec + the
// Apollo-Require-Preflight CSRF header). Resolver suites inject the file object directly; these cover the
// multipart parsing layer itself (filename decoding, malformed bodies).
describe('GraphQL multipart upload transport (real graphql-upload over HTTP)', () => {
    let app: Express;
    let agent: ReturnType<typeof request.agent>;
    let idVocabulary: number;

    const UPLOAD_MUTATION = `mutation uploadAsset($file: Upload!, $type: Int!) {
    uploadAsset(file: $file, type: $type) {
        status
        idAssetVersions
        error
    }
}`;

    beforeAll(async () => {
        const httpServer: HttpServer | null = await HttpServer.getInstance();
        if (!httpServer)
            throw new Error('HttpServer.getInstance() returned null');
        app = httpServer.app;

        const vocabulary = await CACHE.VocabularyCache.vocabularyByEnum(COMMON.eVocabularyID.eAssetAssetTypeOther);
        if (!vocabulary)
            throw new Error('asset type vocabulary unavailable');
        idVocabulary = vocabulary.idVocabulary;

        // Local auth treats password === email, so a fresh active user can log in through /auth/login.
        const email = `gql-upload-transport-${Date.now()}@si.edu`;
        const user = new DBAPI.User({
            Name: 'GQL Upload Transport Test', EmailAddress: email, SecurityID: 'SECURITY_ID',
            Active: true, DateActivated: new Date(), DateDisabled: null,
            WorkflowNotificationTime: new Date(), EmailSettings: 0, idUser: 0, SlackID: '',
        });
        expect(await user.create()).toBe(true);
        agent = request.agent(app);
        const login = await agent.post('/auth/login').send({ email, password: email }).expect(200);
        expect(login.body.success).toBe(true);
    });

    afterAll(async () => {
        await HttpServer.shutdown();
    });

    const operations = (): string => JSON.stringify({ query: UPLOAD_MUTATION, variables: { file: null, type: idVocabulary } });
    const map: string = JSON.stringify({ 0: ['variables.file'] });

    test('a UTF-8 filename sent as raw multipart bytes is stored decoded and sanitized', async () => {
        // The multipart body carries the filename as raw UTF-8 bytes, as browsers send it.
        const res = await agent.post('/graphql')
            .set('Apollo-Require-Preflight', 'true')
            .field('operations', operations())
            .field('map', map)
            .attach('0', Buffer.from('packrat multipart transport test\n'), { filename: 'Scan – Final’s.txt', contentType: 'text/plain' })
            .expect(200);

        expect(res.body.errors).toBeUndefined();
        const result = res.body.data.uploadAsset;
        expect(result.error).toBeNull();
        expect(result.status).toBe('COMPLETE');
        expect(result.idAssetVersions).toHaveLength(1);

        const assetVersion: DBAPI.AssetVersion | null = await DBAPI.AssetVersion.fetch(result.idAssetVersions[0]);
        expect(assetVersion?.FileName).toBe('Scan - Final\'s.txt');
        expect(assetVersion?.StorageSize).toBe(BigInt('packrat multipart transport test\n'.length));
    });

    test('a malformed multipart body is reported as a failed upload and the server keeps serving', async () => {
        expectLogErrors('GraphQL.Upload.Asset', 'GraphQL.Upload.AssetWorker');

        const boundary: string = '----packratMalformedBoundary';
        const body: string =
            `--${boundary}\r\nContent-Disposition: form-data; name="operations"\r\n\r\n${operations()}\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="map"\r\n\r\n${map}\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="0"; filename="x.txt"\r\nContent-Type\r\n\r\nabc`;

        const res = await agent.post('/graphql')
            .set('Apollo-Require-Preflight', 'true')
            .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
            .send(body)
            .expect(200);

        const result = res.body.data.uploadAsset;
        expect(result.status).toBe('FAILED');
        expect(result.error).toMatch(/^Upload stream failed: /);

        // the process is still healthy
        await agent.get('/heartbeat').expect(200);
    });
});
