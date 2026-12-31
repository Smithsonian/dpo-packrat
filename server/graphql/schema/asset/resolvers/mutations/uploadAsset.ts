import { ReadStream } from 'fs-extra';
import { MutationUploadAssetArgs, UploadAssetResult, UploadStatus, User /*, AssetType */ } from '../../../../../types/graphql';
import { ResolverBase, IWorkflowHelper } from '../../../ResolverBase';
import { Parent, Context } from '../../../../../types/resolvers';
import * as STORE from '../../../../../storage/interface';
import * as H from '../../../../../utils/helpers';
import * as CACHE from '../../../../../cache';
import * as DBAPI from '../../../../../db';
import * as WF from '../../../../../workflow/interface';
import * as REP from '../../../../../report/interface';
import { RouteBuilder, eHrefMode } from '../../../../../http/routes/routeBuilder';
import { ASL, ASR, LocalStore } from '../../../../../utils/localStore';
import { AuditFactory } from '../../../../../audit/interface/AuditFactory';
import { eAuditType } from '../../../../../db/api/ObjectType';
import * as COMMON from '@dpo-packrat/common';
import { RecordKeeper as RK } from '../../../../../records/recordKeeper';
import { Authorization, AUTH_ERROR } from '../../../../../auth/Authorization';

interface StreamOptions {
    highWaterMark?: number;  // the buffer size and should range between 64kb and 1024kb depending on disk & network I/O.
}
interface ApolloFile {
    filename: string;
    mimetype: string;
    encoding: string;
    createReadStream: (options?: StreamOptions) => ReadStream;
}

/** Placeholder for an upload whose file part never arrived; it has no name and no readable content. */
const UNRECEIVED_FILE: ApolloFile = {
    filename: '',
    mimetype: '',
    encoding: '',
    createReadStream: () => { throw new Error('no file received in the upload request'); },
};

export default async function uploadAsset(_: Parent, args: MutationUploadAssetArgs, context: Context): Promise<UploadAssetResult> {
    // Authorization: check access to the attachment target SystemObject (fail-closed)
    const ctx = Authorization.getContext();
    if (args.idSOAttachment) {
        if (!ctx || !await Authorization.canAccessSystemObject(ctx, args.idSOAttachment))
            return { status: UploadStatus.Failed, error: AUTH_ERROR.ACCESS_DENIED };
    }

    const profileKey: string = 'upload: '+H.Helpers.randomSlug();
    RK.logInfo(RK.LogSection.eGQL,'upload asset request',undefined,args,'GraphQL.Upload.Asset',true);
    RK.profile(profileKey,RK.LogSection.eGQL,'upload asset',{},'GraphQL.Upload.Asset');
    const { user } = context;

    // using GraphQL and graphql-upload middleware the client sends a multi-part/form upload (stream)
    // this stream is written to a temporary file (os.tmpdir()) by the middleware as it arrives. args.file
    // returns a Promise that resolves to the file's metadata and a routine to get a ReadStream to that
    // temporary file. The Promise rejects if the request fails before the file part arrives (malformed
    // multipart data, client disconnect), which is reported as a failed upload below.
    //
    // NOTE: getting the ReadStream does NOT mean the file has been fully written to disk yet. The ReadStream
    // follows the temporary file as it grows and ends when the upload completes; a client disconnect or a
    // size-limit breach mid-transfer surfaces as an 'error' event on that stream.
    const memoryBefore = process.memoryUsage();
    RK.logDebug(RK.LogSection.eGQL,'PRE wait file',undefined,{ type: args.type, idAsset: args.idAsset, idSOAttachment: args.idSOAttachment },'GraphQL.Upload.Asset');
    let apolloFile: ApolloFile;
    try {
        const received: ApolloFile | null | undefined = await args.file;
        if (!received)
            throw new Error('no file received in the upload request');
        apolloFile = { ...received, filename: H.Helpers.decodeMultipartFilename(received.filename) };
    } catch (error) {
        const message: string = H.Helpers.getErrorString(error);
        RK.logError(RK.LogSection.eGQL,'upload stream failed',message,{ type: args.type, idAsset: args.idAsset, idSOAttachment: args.idSOAttachment },'GraphQL.Upload.Asset');
        const failedWorker: UploadAssetWorker = new UploadAssetWorker(user, UNRECEIVED_FILE, args.idAsset, args.type, args.idSOAttachment);
        const failedResult: UploadAssetResult = await failedWorker.recordFailure(`Upload stream failed: ${message}`);
        RK.profileEnd(profileKey);
        return failedResult;
    }
    RK.logDebug(RK.LogSection.eGQL,'POST wait file',undefined,{ fileName: apolloFile.filename },'GraphQL.Upload.Asset');
    const uploadAssetWorker: UploadAssetWorker = new UploadAssetWorker(user, apolloFile, args.idAsset, args.type, args.idSOAttachment);
    const workerResult = await uploadAssetWorker.upload();
    const memoryAfter = process.memoryUsage();

    // log our memory consumption and update our profiler to include it
    // RK.logDebug(RK.LogSection.eGQL,'upload asset','request result',{ rss: (memoryBefore.rss-memoryAfter.rss), heap: (memoryBefore.heapUsed-memoryAfter.heapUsed), workerResult },'GraphQL.Upload.Asset');
    RK.profileUpdate(profileKey, { file: apolloFile.filename, type: args.type, idAsset: args.idAsset, rss: (memoryBefore.rss-memoryAfter.rss), heap: (memoryBefore.heapUsed-memoryAfter.heapUsed) });
    RK.profileEnd(profileKey);
    return workerResult;
}

class UploadAssetWorker extends ResolverBase {
    private user: User | undefined;
    private apolloFile: ApolloFile;
    private idAsset: number | undefined | null;
    private type: number;
    private LS: LocalStore | null = null;
    private idSOAttachment: number | undefined | null;
    private idAssetVersions: number[] | null = null;

    constructor(user: User | undefined, apolloFile: ApolloFile, idAsset: number | undefined | null, type: number, idSOAttachment: number | undefined | null) {
        super();
        this.user = user;
        this.apolloFile = apolloFile;
        this.idAsset = idAsset;
        this.type = type;
        this.idSOAttachment = idSOAttachment;
    }

    async upload(): Promise<UploadAssetResult> {
        RK.logInfo(RK.LogSection.eGQL,'asset upload started',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');

        // entry point for file upload requests coming from the client
        this.LS = await ASL.getOrCreateStore();
        return await this.finalize(await this.uploadWorker());
    }

    /** Records an upload that failed before its file could be read (no file part received), so it is
     *  captured in a WorkflowReport and the user is notified the same way as any other failed upload. */
    async recordFailure(error: string): Promise<UploadAssetResult> {
        this.LS = await ASL.getOrCreateStore();
        return await this.finalize({ status: UploadStatus.Failed, error });
    }

    private async finalize(UAR: UploadAssetResult): Promise<UploadAssetResult> {
        const success: boolean = (UAR.status === UploadStatus.Complete);

        // If upload failed before workflow was created (e.g. stream timeout/disconnect),
        // create a minimal workflow now so errors are captured in a WorkflowReport
        // and the user receives a failure notification instead of silent log-only errors.
        if (!success && !this.workflowHelper && this.user) {
            this.workflowHelper = await this.createFailureWorkflow();
        }

        // Flush report content before updating status so the notification includes all details
        if (success) {
            await this.appendToWFReport('<b>Upload succeeded</b>');
            RK.logInfo(RK.LogSection.eGQL,'asset upload success',undefined,{ file: this.apolloFile.filename, ...UAR },'GraphQL.Upload.AssetWorker');
        } else {
            // error=true so this is recorded as an error-level event: it drives the report summary's error
            // tally + first-error message, which the workflow list's Error column reads for this job-less
            // workflow (no JobRun to carry the error).
            await this.appendToWFReport(`<b>Upload failed</b>: ${UAR.error}`, false, true);
            RK.logError(RK.LogSection.eGQL,'asset upload failed',UAR.error ?? 'unknown error',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
        }

        if (this.workflowHelper?.workflow)
            await this.workflowHelper.workflow.updateStatus(success ? COMMON.eWorkflowJobRunStatus.eDone : COMMON.eWorkflowJobRunStatus.eError);

        // Record the uploaded file on the workflow summary so the workflow list's Object column shows
        // what was uploaded (the upload workflow runs no Cook job, so it has no summary otherwise).
        if (this.workflowHelper?.workflowReport) {
            const uploadedName: string = (this.apolloFile.filename ?? '').split(/[\\/]/).pop() ?? '';
            if (uploadedName)
                await RK.reportSetSummary({ input: uploadedName }, this.workflowHelper.workflowReport);
        }

        // Surface any non-blocking warnings this upload's inspect emitted so the client can nudge the
        // user to the Workflow report. Read from the request scope, not another job's report.
        UAR.warnings = this.LS?.reportWarningCount ?? 0;

        return UAR;
    }

    private async uploadWorker(): Promise<UploadAssetResult> {
        // creates a WorkflowReport for the upload request allowing for asynchronous handling
        RK.logDebug(RK.LogSection.eGQL,'upload worker started',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');

        const { filename: rawFilename, createReadStream } = this.apolloFile;
        const filename = H.Helpers.sanitizeFilename(rawFilename);
        if (filename !== rawFilename)
            RK.logWarning(RK.LogSection.eGQL,'filename sanitized','Unicode characters replaced with ASCII equivalents',{ original: rawFilename, sanitized: filename },'GraphQL.Upload.AssetWorker');
        const url: string = `/ingestion/uploads/${filename}`;
        // Derive intent from the mode the worker is about to enter so the
        // audit row reads as e.g. "Uploaded Asset — New version of asset"
        // instead of just a URL. Same branching as the report messages below.
        const reason: string = this.idAsset
            ? 'New version of asset'
            : this.idSOAttachment
                ? 'Scene attachment'
                : 'New asset';
        const auditResult: boolean = await AuditFactory.emitSemantic({
            action: eAuditType.eActionUpload,
            target: { eObjectType: COMMON.eSystemObjectType.eAsset, idObject: this.idAsset ?? 0 },
            payload: { url, fileName: filename, reason, source: 'GraphQL upload', auth: (this.user !== undefined) },
        });
        if(auditResult===false) {
            RK.logError(RK.LogSection.eGQL,'property check failed','unknown error',{ file: this.apolloFile.filename, url, idUser: this.user?.idUser ?? -1, idAsset: this.idAsset },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'Failed property audit' };
        }
        if (!this.user) {
            RK.logError(RK.LogSection.eGQL,'auth check failed','user not authenticated',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Noauth, error: 'User not authenticated' };
        }

        // if an idAsset was provided then we are trying to update an existing asset
        // else if an 'attachment' is specified (this is a child) then we will try to attach
        // otherwise, we are adding a new asset to the system
        if (this.idAsset) {
            RK.logDebug(RK.LogSection.eGQL,'asset updating',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            await this.appendToWFReport(`<b>Upload starting</b>: UPDATE ${filename}`, false);
        } else if (this.idSOAttachment) {
            RK.logDebug(RK.LogSection.eGQL,'asset attaching',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            await this.appendToWFReport(`<b>Upload starting</b>: ATTACH ${filename}`, false);
        } else {
            RK.logDebug(RK.LogSection.eGQL,'asset creating',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            await this.appendToWFReport(`<b>Upload starting</b>: ADD ${filename}`, false);
        }

        const storage: STORE.IStorage | null = await STORE.StorageFactory.getInstance(); /* istanbul ignore next */
        if (!storage) {
            RK.logCritical(RK.LogSection.eGQL,'storage system failed','unable to retrieve Storage Implementation from StorageFactory',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'Storage system unavailable' };
        }

        // get a write stream for us to store the incoming stream
        const WSResult: STORE.WriteStreamResult = await storage.writeStream(filename);
        if (!WSResult.success || !WSResult.writeStream || !WSResult.storageKey) {
            RK.logError(RK.LogSection.eGQL,'storage system failed','unable to retrieve write stream from IStroage',{ file: this.apolloFile.filename, error: WSResult.error },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'Storage unavailable' };
        }
        RK.logDebug(RK.LogSection.eGQL,'write stream created',undefined, { filename },'GraphQL.Upload.AssetWorker');
        const { writeStream, storageKey } = WSResult;
        const vocabulary: DBAPI.Vocabulary | undefined = await CACHE.VocabularyCache.vocabulary(this.type);
        if (!vocabulary) {
            RK.logError(RK.LogSection.eGQL,'vocabulary failed','unable to retrieve asset type vocabulary',{ file: this.apolloFile.filename, type: this.type },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'Unable to retrieve asset type vocabulary' };
        }

        try {
            // write our incoming stream of bytes to a file in local storage (staging)
            RK.logDebug(RK.LogSection.eGQL,'PRE create read stream',undefined, { filename },'GraphQL.Upload.AssetWorker');
            const fileStream = createReadStream({ highWaterMark: 1024 * 1024 });
            RK.logDebug(RK.LogSection.eGQL,'POST create read stream',undefined, { filename },'GraphQL.Upload.AssetWorker');
            const stream = fileStream.pipe(writeStream);
            RK.logDebug(RK.LogSection.eGQL,'upload staging','writing stream to staging',{ file: this.apolloFile.filename, path: fileStream.path },'GraphQL.Upload.AssetWorker');

            return await new Promise((resolve) => {
                let isResolved = false;
                const safeResolve = (value) => {
                    // make sure Promise resolves only one and avoid multiple calls
                    if (!isResolved) {
                        isResolved = true;
                        resolve(value);
                    }
                };

                // file (read) stream callbacks. taking bytes transfered from the buffer
                fileStream.once('error', ASR.bind(async (error) => {
                    RK.logError(RK.LogSection.eGQL,'filestream failed',H.Helpers.getErrorString(error),{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
                    await this.appendToWFReport(`FileStream error: ${error.message}`, false, true);

                    await storage.discardWriteStream({ storageKey });
                    safeResolve({ status: UploadStatus.Failed, error: `FileStream error: ${error.message}` });
                    // stream.emit('error', error);
                }));
                fileStream.once('end', () => {
                    RK.logDebug(RK.LogSection.eGQL,'filestream finished',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
                });
                fileStream.once('close', () => {
                    RK.logDebug(RK.LogSection.eGQL,'filestream closed',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
                });

                // (write) stream callbacks for storing the transferred bytes to disk
                const thresholdOffset: number = 10*1024*1024;
                let totalBytes: number = 0;
                let nextThreshold: number = thresholdOffset;

                stream.on('data', (chunk) => {
                    totalBytes += chunk.length;
                    if(totalBytes>=nextThreshold) {
                        RK.logDebug(RK.LogSection.eGQL,'transferred bytes','transferred from tmp to staging',{ file: this.apolloFile.filename, totalBytes, url },'GraphQL.Upload.AssetWorker');
                        nextThreshold += thresholdOffset;
                    }
                });
                stream.once('finish', ASR.bind(async () => {
                    // resolve(this.uploadWorkerOnFinish(storageKey, filename, vocabulary.idVocabulary));
                    safeResolve(await this.uploadWorkerOnFinish(storageKey, filename, vocabulary.idVocabulary));
                }));
                stream.once('error', ASR.bind(async (error) => {
                    RK.logError(RK.LogSection.eGQL,'writestream failed',H.Helpers.getErrorString(error),{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
                    await this.appendToWFReport(`UploadAssetWorker.uploadWorker: upload failed (${error.message})`, false, true);

                    await storage.discardWriteStream({ storageKey });
                    safeResolve({ status: UploadStatus.Failed, error: `Upload failed (${error.message})` });
                }));
                stream.once('close', () => {
                    RK.logDebug(RK.LogSection.eGQL,'writestream closed',undefined,{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
                });
                // stream.on('drain', () => {
                //     LOG.info('UploadAssetWorker.uploadWorker: stream drained.',LOG.LS.eDEBUG);
                // });
            });
        } catch (error) {
            RK.logError(RK.LogSection.eGQL,'upload worker failed',H.Helpers.getErrorString(error),{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'Upload failed' };
        }
    }

    private async uploadWorkerOnFinish(storageKey: string, filename: string, idVocabulary: number): Promise<UploadAssetResult> {

        // grab our local storage and log context in case it's lost
        const LSLocal: LocalStore | undefined = ASL.getStore();
        ASL.checkLocalStore('UploadAssetVersion.uploadWorkerOnFinish',true);
        if (LSLocal)
            return await this.uploadWorkerOnFinishWorker(storageKey, filename, idVocabulary);

        // if we can't get the local storage system we will use the cache
        // TODO: do we want this as it occurs when the context is lost for ASL. when is the cache set?
        //       if CACHE is used how does it sync back with the main storage system?
        if (this.LS) {
            RK.logWarning(RK.LogSection.eGQL,'context store failed','missing LocalStore on finish. using cached value',{ file: this.apolloFile.filename, storageKey, idVocabulary },'GraphQL.Upload.AssetWorker');

            return ASL.run(this.LS, async () => {
                return await this.uploadWorkerOnFinishWorker(storageKey, filename, idVocabulary);
            });
        } else {
            RK.logError(RK.LogSection.eGQL,'context store failed','missing LocalStore. no cached value',{ file: this.apolloFile.filename, storageKey, idVocabulary },'GraphQL.Upload.AssetWorker');
        }

        RK.logDebug(RK.LogSection.eGQL,'upload worker finished',undefined,{ file: this.apolloFile.filename, storageKey, idVocabulary },'GraphQL.Upload.AssetWorker');
        return await this.uploadWorkerOnFinishWorker(storageKey, filename, idVocabulary);
    }

    private async uploadWorkerOnFinishWorker(storageKey: string, filename: string, idVocabulary: number): Promise<UploadAssetResult> {
        // RK.logInfo(RK.LogSection.eGQL,'upload worker','finishing worker and adding new assets',{ file: this.apolloFile.filename, storageKey, idVocabulary },'GraphQL.Upload.AssetWorker');

        const idUser: number = this.user!.idUser;  
        const opInfo: STORE.OperationInfo | null = await STORE.AssetStorageAdapter.computeOperationInfo(idUser,
            this.idAsset
                ? `Uploaded new version of asset ${this.idAsset}, with filename ${filename}`
                : `Uploaded new asset ${filename}`);
        if (!opInfo) {
            const error: string = `uploadAsset unable to compute operation info from user ${idUser}`;
            RK.logError(RK.LogSection.eGQL,'info compute failed','unable to compute operation info',{ file: this.apolloFile.filename, idUser },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error };
        }

        let commitResult: STORE.AssetStorageResultCommit;
        if (!this.idAsset) { // create new asset and asset version
            const ASCNAI: STORE.AssetStorageCommitNewAssetInput = {
                storageKey,
                storageHash: null,
                FileName: filename,
                FilePath: '',
                idAssetGroup: 0,
                idVAssetType: idVocabulary,
                idSOAttachment: this.idSOAttachment,
                opInfo,
                DateCreated: new Date()
            };

            RK.logDebug(RK.LogSection.eGQL,'asset commit success',undefined,{ file: this.apolloFile.filename, storageKey: ASCNAI.storageKey, idVAssetType: ASCNAI.idVAssetType, idSOAttachment: ASCNAI.idSOAttachment },'GraphQL.Upload.AssetWorker');
            commitResult = await STORE.AssetStorageAdapter.commitNewAsset(ASCNAI);
        } else { // update existing asset with new asset version
            const asset: DBAPI.Asset | null = await DBAPI.Asset.fetch(this.idAsset);
            if (!asset) {
                const error: string = `uploadAsset unable to fetch asset ${this.idAsset}`;
                RK.logError(RK.LogSection.eGQL,'asset fetch failed','not in DB',{ file: this.apolloFile.filename, idAsset: this.idAsset },'GraphQL.Upload.AssetWorker');
                return { status: UploadStatus.Failed, error };
            }

            const assetVersion: DBAPI.AssetVersion | null = await DBAPI.AssetVersion.fetchLatestFromAsset(this.idAsset);
            if (!assetVersion) {
                const error: string = `uploadAsset unable to fetch latest asset version from asset ${this.idAsset}`;
                RK.logError(RK.LogSection.eGQL,'asset version fetch failed','unable to fetch latest',{ file: this.apolloFile.filename, idAsset: this.idAsset },'GraphQL.Upload.AssetWorker');
                return { status: UploadStatus.Failed, error };
            }

            const ASCNAVI: STORE.AssetStorageCommitNewAssetVersionInput = {
                storageKey,
                storageHash: null,
                asset,
                idSOAttachment: this.idSOAttachment,
                assetNameOverride: filename,
                FilePath: assetVersion.FilePath,
                opInfo,
                DateCreated: new Date()
            };

            RK.logDebug(RK.LogSection.eGQL,'asset version commit success',undefined,{ file: this.apolloFile.filename, path: ASCNAVI.FilePath, storageKey: ASCNAVI.storageKey, idVAssetType: ASCNAVI.asset.idAsset, idSOAttachment: ASCNAVI.idSOAttachment, },'GraphQL.Upload.AssetWorker');
            commitResult = await STORE.AssetStorageAdapter.commitNewAssetVersion(ASCNAVI);
        }

        if (!commitResult.success) {
            RK.logError(RK.LogSection.eGQL,'asset commit failed',H.Helpers.getErrorString(commitResult.error),{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: commitResult.error };
        }
        // commitResult.assets; commitResult.assetVersions; <-- These have been created
        const { assetVersions } = commitResult;
        if (!assetVersions) {
            RK.logError(RK.LogSection.eGQL,'asset check failed','no asset versions created',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: 'No Asset Versions created' };
        }

        this.workflowHelper = await this.createUploadWorkflow(assetVersions);
        if (this.workflowHelper.success)
            return { status: UploadStatus.Complete, idAssetVersions: this.idAssetVersions };
        else {
            RK.logError(RK.LogSection.eGQL,'workflow create failed',H.Helpers.getErrorString(this.workflowHelper.error),{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { status: UploadStatus.Failed, error: this.workflowHelper.error, idAssetVersions: this.idAssetVersions };
        }
    }

    async createUploadWorkflow(assetVersions: DBAPI.AssetVersion[]): Promise<IWorkflowHelper> {
        const workflowEngine: WF.IWorkflowEngine | null = await WF.WorkflowFactory.getInstance();
        if (!workflowEngine) {
            const error: string = 'uploadAsset createWorkflow could not load WorkflowEngine';
            RK.logCritical(RK.LogSection.eGQL,'workflow factory failed','cannot load WorkflowEngine',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { success: false, error };
        }

        // Map asset versions to system object array
        const idSystemObject: number[] = [];
        for (const assetVersion of assetVersions) {
            const oID: DBAPI.ObjectIDAndType = {
                idObject: assetVersion.idAssetVersion,
                eObjectType: COMMON.eSystemObjectType.eAssetVersion,
            };
            const SOI: DBAPI.SystemObjectInfo | undefined = await CACHE.SystemObjectCache.getSystemFromObjectID(oID);
            if (SOI) {
                idSystemObject.push(SOI.idSystemObject);

                const path: string = SOI ? RouteBuilder.RepositoryDetails(SOI.idSystemObject, eHrefMode.ePrependClientURL) : '';
                const href: string = H.Helpers.computeHref(path, assetVersion.FileName);

                RK.logInfo(RK.LogSection.eGQL,'asset version upload success',undefined,{ file: this.apolloFile.filename, path },'GraphQL.Upload.AssetWorker');
                await this.appendToWFReport(`Uploaded asset: ${href}`);
            } else {
                RK.logError(RK.LogSection.eGQL,'asset version upload failed','unable to fetch system object',{ file: this.apolloFile.filename, ...oID },'GraphQL.Upload.AssetWorker');
            }
        }

        // Determine idProject for workflow by traversing object hierarchy
        // NOTE: If multiple projects are related, idProject remains undefined because we cannot
        // determine which project is the "correct" one. The FK constraint prevents using
        // a sentinel value like -1.
        let idProject: number | undefined = undefined;
        if (idSystemObject.length > 0) {
            const OG: DBAPI.ObjectGraph = new DBAPI.ObjectGraph(idSystemObject[0], DBAPI.eObjectGraphMode.eAncestors);
            if (await OG.fetch()) {
                if (OG.project && OG.project.length === 1) {
                    idProject = OG.project[0].idProject;
                }
                // If OG.project.length > 1, leave idProject undefined (ambiguous)
            }
        }

        const wfParams: WF.WorkflowParameters = {
            eWorkflowType: COMMON.eVocabularyID.eWorkflowTypeUpload,
            idSystemObject,
            idProject,
            idUserInitiator: this.user!.idUser,  
        };

        const workflow: WF.IWorkflow | null = await workflowEngine.create(wfParams);
        if (!workflow) {
            const error: string = `unable to create Upload workflow: ${JSON.stringify(wfParams)}`;
            RK.logError(RK.LogSection.eGQL,'workflow create failed',undefined,{ file: this.apolloFile.filename, ...wfParams },'GraphQL.Upload.AssetWorker');
            return { success: false, error };
        }
        const workflowObj: DBAPI.Workflow | null = await workflow.getWorkflowObject();

        const workflowReport: REP.IReport | null = await REP.ReportFactory.getReport();
        const results: H.IOResults = workflow ? await workflow.waitForCompletion(1 * 60 * 60 * 1000) : { success: true }; // 1 hour
        if (!results.success) {
            for (const assetVersion of assetVersions)
                await UploadAssetWorker.retireFailedUpload(assetVersion);

            RK.logError(RK.LogSection.eGQL,'workflow failed',H.Helpers.getErrorString(results.error),{ file: this.apolloFile.filename, idWorkflow: workflowObj?.idWorkflow ?? -1 },'GraphQL.Upload.AssetWorker');
            return results;
        }

        this.idAssetVersions = [];
        for (const assetVersion of assetVersions)
            this.idAssetVersions.push(assetVersion.idAssetVersion);

        RK.logInfo(RK.LogSection.eGQL,'workflow create success',undefined,{ file: this.apolloFile.filename, idWorkflow: workflowObj?.idWorkflow ?? -1 },'GraphQL.Upload.AssetWorker');
        return { success: true, workflowEngine, workflow, workflowReport };
    }

    private async createFailureWorkflow(): Promise<IWorkflowHelper> {
        const workflowEngine: WF.IWorkflowEngine | null = await WF.WorkflowFactory.getInstance();
        if (!workflowEngine) {
            RK.logError(RK.LogSection.eGQL,'failure workflow failed','cannot load WorkflowEngine',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { success: false, error: 'Unable to create failure workflow' };
        }

        const wfParams: WF.WorkflowParameters = {
            eWorkflowType: COMMON.eVocabularyID.eWorkflowTypeUpload,
            idUserInitiator: this.user!.idUser,  
        };

        const workflow: WF.IWorkflow | null = await workflowEngine.create(wfParams);
        if (!workflow) {
            RK.logError(RK.LogSection.eGQL,'failure workflow failed','unable to create workflow',{ file: this.apolloFile.filename },'GraphQL.Upload.AssetWorker');
            return { success: false, error: 'Unable to create failure workflow' };
        }

        const workflowReport: REP.IReport | null = await REP.ReportFactory.getReport();
        return { success: true, workflowEngine, workflow, workflowReport };
    }

    private static async retireFailedUpload(assetVersion: DBAPI.AssetVersion): Promise<H.IOResults> {
        const ASR: STORE.AssetStorageResult = await STORE.AssetStorageAdapter.discardAssetVersion(assetVersion);
        if (!ASR.success) {
            const error: string = `post-upload workflow error handler failed to discard uploaded asset: ${ASR.error}`;
            RK.logError(RK.LogSection.eGQL,'asset retire failed',H.Helpers.getErrorString(ASR.error),{ file: assetVersion.FileName, idAssetVersion: assetVersion.idAssetVersion, idAsset: assetVersion.idAsset },'GraphQL.Upload.AssetWorker');
            return { success: false, error };
        }
        return { success: true };
    }
}
