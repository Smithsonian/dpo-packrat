import fs from 'fs';
import { join } from 'path';
import GraphQLApi from '../../../../graphql';
import TestSuiteUtils from '../../utils';
import { UploadAssetInput, UploadStatus } from '../../../../types/graphql';
import { Context } from '../../../../types/resolvers';
import { CreateUserInput } from '../../../../types/graphql';
import * as CACHE from '../../../../cache';
import * as DBAPI from '../../../../db';
import * as COMMON from '@dpo-packrat/common';
import * as H from '../../../../utils/helpers';
import { Config } from '../../../../config';
import { expectLogErrors } from '../../../logGate';

let rootRepositoryOrig: string;
let rootRepositoryNew: string;
let rootStagingOrig: string;
let rootStagingNew: string;

beforeAll(() => {
    rootRepositoryOrig = Config.storage.rootRepository;
    rootStagingOrig = Config.storage.rootStaging;

    rootRepositoryNew = join('var', 'test', H.Helpers.randomSlug());
    rootStagingNew = join('var', 'test', H.Helpers.randomSlug());

    Config.storage.rootRepository = rootRepositoryNew;
    Config.storage.rootStaging = rootStagingNew;
});

afterAll(async () => {
    Config.storage.rootRepository = rootRepositoryOrig;
    Config.storage.rootStaging = rootStagingOrig;
    await H.Helpers.removeDirectory(rootRepositoryNew, true);
    await H.Helpers.removeDirectory(rootStagingNew, true);
    // await H.Helpers.sleep(2000);
});

const uploadAssetTest = (utils: TestSuiteUtils): void => {
    let graphQLApi: GraphQLApi;
    let createUserInput: () => CreateUserInput;

    beforeAll(() => {
        graphQLApi = utils.graphQLApi;
        createUserInput = utils.createUserInput;
    });

    describe('Mutation: uploadAsset', () => {
        test('should work with valid input', async () => {
            const userInput = createUserInput();
            const { User } = await graphQLApi.createUser(userInput);
            expect(User).toBeTruthy();

            if (User) {
                const context: Context = {
                    user: User,
                    isAuthenticated: true
                };

                const filename: string = 'mock.upload.ts';
                const path: string = join(__dirname, `../../../mock/graphql/${filename}`);
                const file = fs.createReadStream(path);

                const Vocabulary = await CACHE.VocabularyCache.vocabularyByEnum(COMMON.eVocabularyID.eAssetAssetTypeOther);
                expect(Vocabulary).toBeTruthy();
                if (Vocabulary) {
                    const { idVocabulary } = Vocabulary;

                    const uploadAssetInput: UploadAssetInput = {
                        file: {
                            createReadStream: () => file,
                            filename,
                            encoding: 'us-ascii',
                            mimetype: 'text/plain'
                        },
                        type: idVocabulary
                    };
                    const { status, idAssetVersions } = await graphQLApi.uploadAsset(uploadAssetInput, context);
                    expect(status).toBe(UploadStatus.Complete);
                    expect(idAssetVersions?.length ?? 0).toBeGreaterThan(0);
                }
            }
        });

        test('should store a UTF-8 filename sent as raw multipart bytes', async () => {
            const { User } = await graphQLApi.createUser(createUserInput());
            expect(User).toBeTruthy();
            const Vocabulary = await CACHE.VocabularyCache.vocabularyByEnum(COMMON.eVocabularyID.eAssetAssetTypeOther);
            expect(Vocabulary).toBeTruthy();
            if (!User || !Vocabulary)
                return;

            // the multipart parser yields one latin1 character per UTF-8 byte of the browser's filename
            const sentName: string = 'Scan – Final’s.txt';
            const parsedName: string = Buffer.from(sentName, 'utf8').toString('latin1');
            const path: string = join(__dirname, '../../../mock/graphql/mock.upload.ts');
            const uploadAssetInput: UploadAssetInput = {
                file: {
                    createReadStream: () => fs.createReadStream(path),
                    filename: parsedName,
                    encoding: '7bit',
                    mimetype: 'text/plain'
                },
                type: Vocabulary.idVocabulary
            };
            const { status, idAssetVersions } = await graphQLApi.uploadAsset(uploadAssetInput, { user: User, isAuthenticated: true });
            expect(status).toBe(UploadStatus.Complete);
            expect(idAssetVersions?.length).toBe(1);

            const assetVersion: DBAPI.AssetVersion | null = await DBAPI.AssetVersion.fetch(idAssetVersions![0]);
            expect(assetVersion?.FileName).toBe('Scan - Final\'s.txt');
        });

        test('should report a failed upload when the file part never arrives', async () => {
            const { User } = await graphQLApi.createUser(createUserInput());
            expect(User).toBeTruthy();
            const Vocabulary = await CACHE.VocabularyCache.vocabularyByEnum(COMMON.eVocabularyID.eAssetAssetTypeOther);
            expect(Vocabulary).toBeTruthy();
            if (!User || !Vocabulary)
                return;

            expectLogErrors('GraphQL.Upload.Asset', 'GraphQL.Upload.AssetWorker');

            // graphql-upload rejects the file promise when the request fails before the file part arrives
            const neverArrives = { then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error('Request disconnected during file upload stream parsing.')) };
            const uploadAssetInput: UploadAssetInput = { file: neverArrives, type: Vocabulary.idVocabulary };
            const { status, error } = await graphQLApi.uploadAsset(uploadAssetInput, { user: User, isAuthenticated: true });
            expect(status).toBe(UploadStatus.Failed);
            expect(error).toBe('Upload stream failed: Request disconnected during file upload stream parsing.');
        });

        test('should fail with invalid input', async () => {
            const userInput = createUserInput();
            const { User } = await graphQLApi.createUser(userInput);
            expect(User).toBeTruthy();

            if (User) {
                const context: Context = {
                    user: User,
                    isAuthenticated: true
                };

                const Vocabulary = await CACHE.VocabularyCache.vocabularySetEntriesByEnum(COMMON.eVocabularySetID.eAssetAssetType);
                expect(Vocabulary).toBeTruthy();

                if (Vocabulary) {
                    const [{ idVocabulary }] = Vocabulary;
                    const uploadAssetInput: UploadAssetInput = {
                        file: null,
                        type: idVocabulary
                    };

                    await expect(graphQLApi.uploadAsset(uploadAssetInput, context)).rejects.toThrow();
                }
            }
        });
    });
};

export default uploadAssetTest;
