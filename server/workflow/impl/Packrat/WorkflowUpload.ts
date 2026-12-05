import * as WF from '../../interface';
import { WorkflowUtil, WorkflowUtilExtractAssetVersions } from './WorkflowUtil';
import * as DBAPI from '../../../db';
import * as CACHE from '../../../cache';
import * as COMMON from '@dpo-packrat/common';
import { Config } from '../../../config';
import * as STORE from '../../../storage/interface';
import * as REP from '../../../report/interface';
import * as H from '../../../utils/helpers';
import { ZipFile } from '../../../utils';
import { SvxReader, detectSvxReferenceCaseMismatches } from '../../../utils/parser';
import { RecordKeeper as RK } from '../../../records/recordKeeper';
import { findModelUpdateNameMismatches, ModelNameMismatch, ModelRoleFile, modelUpdateNameMismatchMessage,
    packageHasSceneFile, sceneUpdateMissingSceneFileMessage, sceneUpdateModelOnlyMessage } from '../../../utils/updatePackageGuard';

// import * as sharp from 'sharp';
import sharp from 'sharp';
import * as path from 'path';

// This Workflow represents an upload action, typically initiated by a user.
// The workflow itself performs no actual upload work (upload is performed in the graphQl uploadData routine)
// Instead, this workflow provide a means for gathering ingestion report output
export class WorkflowUpload implements WF.IWorkflow {
    private workflowParams: WF.WorkflowParameters;
    private workflowData: DBAPI.WorkflowConstellation;
    private workflowReport: REP.IReport | null = null;
    private results: H.IOResults = { success: true };

    static async constructWorkflow(workflowParams: WF.WorkflowParameters, WFC: DBAPI.WorkflowConstellation): Promise<WorkflowUpload | null> {
        return new WorkflowUpload(workflowParams, WFC);
    }

    constructor(workflowParams: WF.WorkflowParameters, workflowData: DBAPI.WorkflowConstellation) {
        this.workflowParams = workflowParams;
        this.workflowData = workflowData;
        this.workflowParams; this.workflowData;
    }

    async start(): Promise<H.IOResults> {
        this.workflowReport = await REP.ReportFactory.getReport();

        const workflowStep: DBAPI.WorkflowStep | null = (!this.workflowData.workflowStep || this.workflowData.workflowStep.length <= 0)
            ? null : this.workflowData.workflowStep[this.workflowData.workflowStep.length - 1];
        if (workflowStep) {
            workflowStep.setState(COMMON.eWorkflowJobRunStatus.eRunning);
            await workflowStep.update();
        }
        const validateRes: H.IOResults = await this.validateFiles();
        if (!validateRes.success)
            await this.updateStatus(COMMON.eWorkflowJobRunStatus.eError);
        return validateRes;
    }

    async update(_workflowStep: DBAPI.WorkflowStep, _jobRun: DBAPI.JobRun): Promise<WF.WorkflowUpdateResults> {
        return { success: true, workflowComplete: true };
    }

    async updateStatus(eStatus: COMMON.eWorkflowJobRunStatus): Promise<WF.WorkflowUpdateResults> {
        const workflowComplete: boolean = (eStatus === COMMON.eWorkflowJobRunStatus.eDone
            || eStatus === COMMON.eWorkflowJobRunStatus.eError
            || eStatus === COMMON.eWorkflowJobRunStatus.eCancelled);


        // get our step for the current workflow
        const workflowStep: DBAPI.WorkflowStep | null = (!this.workflowData.workflowStep || this.workflowData.workflowStep.length <= 0)
            ? null : this.workflowData.workflowStep[this.workflowData.workflowStep.length - 1];
        if (!workflowStep)
            return { success: false, workflowComplete, error: 'Missing WorkflowStep' };

        // update our status and step
        const updated: boolean = (eStatus!==workflowStep?.getState());
        workflowStep.setState(eStatus);
        const success: boolean = await workflowStep.update();

        RK.logInfo(RK.LogSection.eWF,'workflow update',undefined,
            { workflowComplete, updated, eStatus, workflow: this.workflowData.workflow, set: this.workflowData.workflowSet },
            'Workflow.Upload'
        );

        // if we're not updated or not finished then just return
        if(updated!==true || workflowComplete!==true)
            return { success, workflowComplete, error: success ? '' : 'Database Error' };

        // get all workflows connected to same workflow set
        // NOTE: may not get all workflows since the Set doesn't know the total
        // steps until everything finishes. Going to pause a moment to give DB a chance
        await H.Helpers.sleep(3000);
        const workflowSet: number = this.workflowData.workflow?.idWorkflowSet ?? -1;
        const workflows: DBAPI.Workflow[] | null = await DBAPI.Workflow.fetchFromWorkflowSet(workflowSet);
        if(!workflows || workflows.length===0) {
            RK.logDebug(RK.LogSection.eWF,'update status','no workflows found from set', { idWorkflowSet: this.workflowData.workflow?.idWorkflowSet },'Workflow.Upload');
            return { success, workflowComplete, error: success ? '' : 'Database Error' };
        }

        RK.logDebug(RK.LogSection.eWF,'workflow update','collected workflows',{ workflows, workflowSet },'Workflow.Upload');

        // Get all steps from the workflows
        const workflowSteps: DBAPI.WorkflowStep[] | null = await DBAPI.WorkflowStep.fetchFromWorkflowSet(workflowSet);
        if(!workflowSteps || workflowSteps.length===0)
            return { success, workflowComplete, error: success ? '' : 'Database Error' };

        RK.logDebug(RK.LogSection.eWF,'workflow step update','collected steps',{ workflowSteps },'Workflow.Upload');

        // see if any are still going, if so return
        const stillRunning: boolean = workflowSteps.some( step => ![4,5,6].includes(step.State));
        RK.logDebug(RK.LogSection.eWF,'workflow step update','still running',{ stillRunning },'Workflow.Upload');
        if(stillRunning===true) {
            RK.logDebug(RK.LogSection.eWF,'step update status','still running', { idWorkflow: this.workflowData.workflow?.idWorkflow, workflowSet },'Workflow.Upload');
            return { success, workflowComplete, error: success ? '' : 'Database Error' };
        }

        // extract the start/end dates for the set
        const { startDate, endDate } = workflowSteps.reduce((acc, { DateCreated, DateCompleted }) => ({
            startDate: acc.startDate < DateCreated ? acc.startDate : DateCreated,
            endDate: (!DateCompleted || acc.endDate > DateCompleted) ? acc.endDate : DateCompleted,
        }), { startDate: workflowSteps[0].DateCreated, endDate: workflowSteps[0].DateCompleted || workflowSteps[0].DateCreated });

        // get our report to inject in the message
        // use first workflow since it will hold everything for the set
        let detailsMessage: string = '';
        const workflowReport: DBAPI.WorkflowReport[] | null = await DBAPI.WorkflowReport.fetchFromWorkflowSet(workflowSet);
        if(workflowReport && workflowReport.length>0) {
            detailsMessage = workflowReport[0].Data;
        }

        switch(eStatus) {
            case COMMON.eWorkflowJobRunStatus.eDone: {
                const url: string = Config.http.clientUrl +'/ingestion/uploads';
                await RK.sendMessage(
                    RK.NotifyType.JOB_PASSED,
                    RK.NotifyGroup.USER,
                    'Upload and Inspection Finished',
                    detailsMessage,
                    startDate,
                    endDate,
                    (url.length>0) ? { url, label: 'Uploads' } : undefined
                );
            } break;

            case COMMON.eWorkflowJobRunStatus.eError: {
                const url: string = Config.http.clientUrl +'/workflow';
                await RK.sendMessage(
                    RK.NotifyType.JOB_FAILED,
                    RK.NotifyGroup.USER,
                    'Upload and Inspection Failed',
                    detailsMessage,
                    startDate,
                    endDate,
                    (url.length>0) ? { url, label: 'Reports' } : undefined
                );
            } break;
        }

        return { success, workflowComplete, error: success ? '' : 'Database Error' };
    }

    async waitForCompletion(_timeout: number): Promise<H.IOResults> {
        return this.results;
    }

    async workflowConstellation(): Promise<DBAPI.WorkflowConstellation | null> {
        return this.workflowData;
    }

    private async validateFiles(): Promise<H.IOResults> {
        this.appendToWFReport('Upload validating files');

        const WFUVersion: WorkflowUtilExtractAssetVersions = await WorkflowUtil.extractAssetVersions(this.workflowParams.idSystemObject);
        if (!WFUVersion.success) {
            this.results = { success: false, error: WFUVersion.error };
            return this.results;
        }

        if (!WFUVersion.systemObjectAssetVersionMap)
            return this.results;

        for (const [ idSystemObject, idAssetVersion ] of WFUVersion.systemObjectAssetVersionMap) {
            const assetVersion: DBAPI.AssetVersion | null = await DBAPI.AssetVersion.fetch(idAssetVersion);
            if (!assetVersion)
                return this.handleError(`WorkflowUpload.validateFiles unable to fetch asset version ${idAssetVersion}`);
            const asset: DBAPI.Asset | null = await DBAPI.Asset.fetch(assetVersion.idAsset);
            if (!asset)
                return this.handleError(`WorkflowUpload.validateFiles unable to load asset for ${assetVersion.idAsset}`);

            // see if the passed in file is a model
            const isModel: boolean = await this.testIfModel(assetVersion.FileName, asset);
            const isVolume: boolean = await this.testIfVolume(assetVersion.FileName, asset);

            const RSR: STORE.ReadStreamResult = await STORE.AssetStorageAdapter.readAssetVersionByID(idAssetVersion);
            if (!RSR.success || !RSR.readStream || !RSR.fileName)
                return this.handleError(`WorkflowUpload.validateFiles unable to read asset version ${JSON.stringify(assetVersion, H.Helpers.saferStringify)}: ${RSR.error}`);
            this.appendToWFReport(`Upload validation of ${RSR.fileName}`);

            // Add Version guard (always enforced), then the package/asset-type compatibility pre-flight
            // (off|warn|enforce). A failure here stops before model/volume/Cook processing.
            let fileRes: H.IOResults = await this.validateUpdateTarget(assetVersion, asset, RSR.fileName);
            if (fileRes.success)
                fileRes = await this.validatePackageType(assetVersion, asset, RSR.fileName);
            if (!fileRes.success) {
                // fall through to the shared post-processing below, which discards the asset version.
            } else if (isModel) {
                // if we're a model, zipped or not, validate the entire file/collection as is:
                fileRes = await this.validateFileModel(RSR.fileName, RSR.readStream, false, idSystemObject);
            } else if (isVolume) {
                if (!Config.features.volumetricIngest)
                    return this.handleError('Volumetric ingest is currently disabled');
                // Volumetric ZIP — inspect as a single archive. Must precede the
                // generic ZIP-cracking branch below or the archive would be unzipped
                // and validated entry-by-entry, defeating the point.
                fileRes = await this.validateFileVolume(RSR.fileName, idSystemObject);
            } else if (path.extname(RSR.fileName).toLowerCase() !== '.zip') { // not a zip
                // we are not a zip
                fileRes = await this.validateFile(RSR.fileName, RSR.readStream, false, idSystemObject, asset);
            } else {
                // it's not a model (e.g. Capture Data)
                // grab our storage instance
                const storage: STORE.IStorage | null = await STORE.StorageFactory.getInstance(); /* istanbul ignore next */
                if (!storage) {
                    const error: string = 'WorkflowUpload.validateFiles: Unable to retrieve Storage Implementation from StorageFactory.getInstace()';
                    return this.handleError(error);
                }

                // figure out our path
                const filePath: string = await storage.stagingFileName(assetVersion.StorageKeyStaging);

                // use ZipFile so we don't need to load it all into memory
                const ZS: ZipFile = new ZipFile(filePath);
                const zipRes: H.IOResults = await ZS.load();
                if (!zipRes.success)
                    return this.handleError(`WorkflowUpload.validateFiles unable to unzip asset version ${RSR.fileName}: ${zipRes.error}`);

                const files: string[] = await ZS.getJustFiles(null);
                if (!files || files.length === 0)
                    return this.handleError('Zip file is unexpectedly empty');
                for (const fileName of files) {
                    const readStream: NodeJS.ReadableStream | null = await ZS.streamContent(fileName);
                    if (!readStream)
                        return this.handleError(`WorkflowUpload.validateFiles unable to fetch read stream for ${fileName} in zip of asset version ${JSON.stringify(assetVersion, H.Helpers.saferStringify)}`);
                    const entryRes: H.IOResults = await this.validateFile(fileName, readStream, true, idSystemObject, asset, files);
                    if (!entryRes.success) {
                        fileRes = entryRes;
                        break;
                    }
                }
            }

            if (fileRes.success) {
                if (assetVersion.Ingested === null) {
                    assetVersion.Ingested = false;
                    if (!await assetVersion.update())
                        this.handleError(`WorkflowUpload.validateFile ${RSR.fileName} post-upload workflow succeeded, but unable to update asset version ingested flag`);
                }
            } else { // fileRes.success === false
                const ASR: STORE.AssetStorageResult = await STORE.AssetStorageAdapter.discardAssetVersion(assetVersion);
                if (!ASR.success)
                    this.handleError(`WorkflowUpload.validateFile ${RSR.fileName} failed to discard failed upload: ${ASR.error}`);
            }
        }

        return this.results;
    }

    // Image formats validated via Sharp. Used to tie image validation to the chosen asset type.
    private static readonly imageFileExtensions: ReadonlySet<string> =
    new Set(['.avif', '.gif', '.jpg', '.jpeg', '.png', '.svg', '.tif', '.tiff', '.webp']);

    private async validateFile(fileName: string, readStream: NodeJS.ReadableStream, fromZip: boolean, idSystemObject: number,
        asset: DBAPI.Asset, packageFiles?: string[]): Promise<H.IOResults> {

        const ext: string = path.extname(fileName).toLowerCase();

        // Volumetric dataset files (.dcm/.pca/.pcr) may only enter via the Volumetric asset type, which
        // is inspected as a whole archive and never reaches validateFile. Reaching here with one means
        // it was placed under a non-volumetric type — reject and hard-fail the upload.
        if (COMMON.isVolumetricFileExtension(ext))
            return this.handleError(`${fileName} is a volumetric dataset file (${ext}) and can only be ingested using the Volumetric asset type`);

        // Scene descriptor is self-describing by name, independent of the asset type.
        if (fileName.toLowerCase().endsWith('.svx.json'))
            return this.validateFileScene(fileName, readStream, packageFiles);

        // Tie remaining validation to the chosen asset type rather than inferring it from content.
        // Files that do not match the type's expected formats are skipped (capture-data sets routinely
        // carry sidecar/metadata files), but the volumetric guard above is never lenient.
        const eAssetType: COMMON.eVocabularyID | undefined = await asset.assetType();
        switch (eAssetType) {
            case COMMON.eVocabularyID.eAssetAssetTypeModel:
            case COMMON.eVocabularyID.eAssetAssetTypeModelGeometryFile:
            case COMMON.eVocabularyID.eAssetAssetTypeModelUVMapFile:
                if (await this.testIfModel(fileName, asset))
                    return this.validateFileModel(fileName, readStream, fromZip, idSystemObject);
                break;

            case COMMON.eVocabularyID.eAssetAssetTypeCaptureDataSetPhotogrammetry:
            case COMMON.eVocabularyID.eAssetAssetTypeCaptureDataFile:
                if (WorkflowUpload.imageFileExtensions.has(ext))
                    return this.validateFileImage(fileName, readStream);
                break;

            default:
                break;
        }

        this.appendToWFReport(`Upload validation skipped for ${fileName}`);
        return { success: true };
    }

    private async validateFileScene(fileName: string, readStream: NodeJS.ReadableStream, packageFiles?: string[]): Promise<H.IOResults> {
        const svxReader: SvxReader = new SvxReader();
        const svxRes: H.IOResults = await svxReader.loadFromStream(readStream);
        RK.logDebug(RK.LogSection.eWF,'validating voyager scene',undefined, { fileName },'Workflow.Upload');
        if (!svxRes.success)
            return this.handleError(`WorkflowUpload.validateFile failed to parse svx file ${fileName}: ${svxRes.error}`);

        // Case-sensitivity guard: verify each SVX reference (derivative model / thumbnail) exists in the
        // package with EXACT case. Filenames are case-sensitive on the (Linux) server, so a mismatch would
        // fail to resolve — block the upload here so it surfaces on the upload workflow, before ingest/Cook.
        if (packageFiles && packageFiles.length > 0 && svxReader.SvxExtraction) {
            const issues = detectSvxReferenceCaseMismatches(packageFiles,
                (svxReader.SvxExtraction.modelDetails ?? []).map(m => m.Name),
                (svxReader.SvxExtraction.nonModelAssets ?? []).map(n => n.uri));
            if (issues.length > 0) {
                // Headline (toast) and the affected files (toast "Details" disclosure) are separated by a
                // blank line; the client splits on it. One file per line for legibility.
                const detail: string = issues.map(o => `${o.kind} '${o.ref}' (present as '${o.actual}')`).join('\n');
                return this.handleError('Scene package reference case mismatch — filenames are case-sensitive. '
                    + `Fix the SVX reference or the file name so they match exactly, then re-upload.\n\n${detail}`);
            }
        }
        return this.appendToWFReport(`Upload validated ${fileName}`);
    }

    private async validateFileImage(fileName: string, readStream: NodeJS.ReadableStream): Promise<H.IOResults> {
        const buffer: Buffer | null = await H.Helpers.readFileFromStream(readStream);
        if (!buffer)
            return this.handleError(`WorkflowUpload.validateFile unable to read stream for ${fileName}`);
        try {
            const SH: sharp.Sharp = sharp(buffer);
            const stats: sharp.Stats = await SH.stats();
            RK.logDebug(RK.LogSection.eWF,'validating image',undefined, { fileName, stats },'Workflow.Upload');
            return (stats.channels.length >= 1)
                ? this.appendToWFReport(`Upload validated ${fileName}`)
                : this.handleError(`WorkflowUpload.validateFile encountered invalid image ${fileName}`);
        } catch (error) {
            const message: string = `WorkflowUpload.validateFile encountered exception processing ${fileName}${(error instanceof Error) ? ': ' + error.message : ''}`;
            return (path.extname(fileName).toLowerCase() !== '.svg') ? this.handleError(message) : this.appendToWFReport(message);
        }
    }

    private async validateFileModel(fileName: string, readStream: NodeJS.ReadableStream, fromZip: boolean, idSystemObject: number): Promise<H.IOResults> {
        const results: H.IOResults = await WorkflowUtil.computeModelMetrics(fileName, undefined, undefined, idSystemObject, undefined,
            !fromZip ? undefined : readStream, this.workflowParams.idProject, this.workflowParams.idUserInitiator);
        if (!results.success)
            return this.handleError(results.error ?? '');
        this.appendToWFReport(`Upload validated ${fileName}${results.error ? ': ' + results.error : ''}`);
        return results;
    }

    private async testIfModel(fileName: string, asset: DBAPI.Asset): Promise<boolean> {
        // compare our model extension to defined vocabulary for models and geometry files.
        // if it doesn't resolve to either type then fail the check.
        if (await CACHE.VocabularyCache.mapModelFileByExtension(fileName) !== undefined)
            return true;
        // might be zipped; check asset
        const eAssetType: COMMON.eVocabularyID | undefined = await asset.assetType();
        switch (eAssetType) {
            case COMMON.eVocabularyID.eAssetAssetTypeModel:
            case COMMON.eVocabularyID.eAssetAssetTypeModelGeometryFile:
                return true;
        }
        return false;
    }

    private async testIfVolume(_fileName: string, asset: DBAPI.Asset): Promise<boolean> {
        const eAssetType: COMMON.eVocabularyID | undefined = await asset.assetType();
        return eAssetType === COMMON.eVocabularyID.eAssetAssetTypeCaptureDataSetVolumetric;
    }

    private async validateFileVolume(fileName: string, idSystemObject: number): Promise<H.IOResults> {
        // Volumetric assets must be ZIP archives. Reject early with a clear message
        // rather than failing inside ZipFile.load on a non-ZIP byte 0.
        if (path.extname(fileName).toLowerCase() !== '.zip')
            return this.handleError(`Volumetric assets must be ZIP archives; got ${fileName}`);

        const results: H.IOResults = await WorkflowUtil.computeVolumeMetrics(fileName, idSystemObject,
            this.workflowParams.idProject, this.workflowParams.idUserInitiator);
        if (!results.success)
            return this.handleError(results.error ?? '');
        this.appendToWFReport(`Upload validated ${fileName}${results.error ? ': ' + results.error : ''}`);
        return results;
    }

    // Friendly labels for the asset types the package validator adjudicates (for user-facing messages).
    private static readonly packageTypeLabels: ReadonlyMap<COMMON.eVocabularyID, string> = new Map([
        [COMMON.eVocabularyID.eAssetAssetTypeModel, 'Model'],
        [COMMON.eVocabularyID.eAssetAssetTypeCaptureDataSetPhotogrammetry, 'Photogrammetry'],
        [COMMON.eVocabularyID.eAssetAssetTypeCaptureDataSetVolumetric, 'Volumetric'],
        [COMMON.eVocabularyID.eAssetAssetTypeScene, 'Scene'],
        [COMMON.eVocabularyID.eAssetAssetTypeProjectDocumentation, 'Project Documentation'],
    ]);

    private packageTypeLabel(type: COMMON.eVocabularyID): string {
        return WorkflowUpload.packageTypeLabels.get(type) ?? COMMON.eVocabularyID[type] ?? String(type);
    }

    // Pre-flight: does the uploaded package's file set match the selected asset type? Honors
    // Config.features.packageValidationMode (off|warn|enforce). Returns failure only in enforce mode on
    // a mismatch; off / warn / compatible all return success.
    private async validatePackageType(assetVersion: DBAPI.AssetVersion, asset: DBAPI.Asset, fileName: string): Promise<H.IOResults> {
        const mode: 'off' | 'warn' | 'enforce' = Config.features.packageValidationMode;
        if (mode === 'off')
            return { success: true };

        const selectedType: COMMON.eVocabularyID | undefined = await asset.assetType();
        if (selectedType === undefined || !COMMON.isValidatableType(selectedType))
            return { success: true };   // Other / Bulk Ingestion / legacy capture types are not gated

        const files: string[] | null = await this.collectPackageFiles(assetVersion, fileName);
        if (!files || files.length === 0)
            return { success: true };   // unreadable / empty here — let normal validation surface it

        const possibleTypes: Set<COMMON.eVocabularyID> = COMMON.assessPackage(files).possibleTypes;
        if (COMMON.isCompatible(selectedType, possibleTypes))
            return { success: true };

        const selectedLabel: string = this.packageTypeLabel(selectedType);
        const detected: string = [...possibleTypes].map(t => this.packageTypeLabel(t)).join(', ') || 'an unrecognized combination of files';
        const message: string = `Upload contents do not match the selected asset type '${selectedLabel}'. Detected: ${detected}.`;

        if (mode === 'enforce')
            return this.handleError(message);

        RK.logWarning(RK.LogSection.eWF, 'package validation mismatch', message, { fileName, selected: selectedLabel, detected }, 'Workflow.Upload');
        await this.appendToWFReport(`[package-validation] would reject (warn mode): ${message}`);
        return { success: true };
    }

    // Add Version on an existing scene or model: the package must update that object, using the file
    // names it already has. Uploads that are not a new version of an existing object pass through.
    private async validateUpdateTarget(assetVersion: DBAPI.AssetVersion, asset: DBAPI.Asset, fileName: string): Promise<H.IOResults> {
        if (!asset.idSystemObject)
            return { success: true };
        const owner: DBAPI.SystemObject | null = await DBAPI.SystemObject.fetch(asset.idSystemObject);
        if (!owner || (!owner.idScene && !owner.idModel))
            return { success: true };

        const files: string[] | null = await this.collectPackageFiles(assetVersion, fileName);
        if (!files || files.length === 0)
            return { success: true };   // unreadable / empty here — let normal validation surface it

        if (owner.idScene) {
            if (await asset.assetType() !== COMMON.eVocabularyID.eAssetAssetTypeScene || packageHasSceneFile(files))
                return { success: true };

            const hasGeometry: boolean = (await this.classifyModelFiles(files)).some(f => f.role === 'geometry');
            if (!hasGeometry)
                return this.handleError(sceneUpdateMissingSceneFileMessage());

            const modelUrls: string[] = [];
            const clientUrl: string = Config.http.clientUrl.replace(/\/$/, '');
            for (const model of await DBAPI.Model.fetchMasterFromScene(owner.idScene) ?? []) {
                const modelSO: DBAPI.SystemObject | null = await DBAPI.SystemObject.fetchFromModelID(model.idModel);
                if (modelSO)
                    modelUrls.push(`${clientUrl}/repository/details/${modelSO.idSystemObject}`);
            }
            return this.handleError(sceneUpdateModelOnlyMessage(modelUrls));
        }

        // A single file versions the selected asset directly; only zip entries are matched by name.
        if (path.extname(fileName).toLowerCase() !== '.zip')
            return { success: true };

        const uploaded: ModelRoleFile[] = await this.classifyModelFiles(files);
        if (uploaded.length === 0)
            return { success: true };

        // current files are the assets of the model's latest version, which is what zip entries are matched against
        const currentVersions: DBAPI.AssetVersion[] = await DBAPI.AssetVersion.fetchLatestFromSystemObject(owner.idSystemObject) ?? [];
        const currentNames: string[] = [];
        for (const idAsset of new Set(currentVersions.map(av => av.idAsset))) {
            const currentAsset: DBAPI.Asset | null = await DBAPI.Asset.fetch(idAsset);
            if (currentAsset)
                currentNames.push(currentAsset.FileName);
        }

        const mismatches: ModelNameMismatch[] = findModelUpdateNameMismatches(uploaded, await this.classifyModelFiles(currentNames));
        return (mismatches.length > 0)
            ? this.handleError(modelUpdateNameMismatchMessage(mismatches))
            : { success: true };
    }

    // Geometry and material files in a list of names; other files are omitted.
    private async classifyModelFiles(fileNames: string[]): Promise<ModelRoleFile[]> {
        const result: ModelRoleFile[] = [];
        for (const fileName of fileNames) {
            if (path.extname(fileName).toLowerCase() === '.mtl')
                result.push({ fileName, role: 'material' });
            else if (await CACHE.VocabularyCache.mapModelFileByExtension(fileName) !== undefined)
                result.push({ fileName, role: 'geometry' });
        }
        return result;
    }

    // Resolve the list of file names a package contains: the entries of a zip, or the single file name.
    // Returns null on an unreadable / corrupt archive so the caller skips assessment and the normal
    // upload path surfaces the real error.
    private async collectPackageFiles(assetVersion: DBAPI.AssetVersion, fileName: string): Promise<string[] | null> {
        if (path.extname(fileName).toLowerCase() !== '.zip')
            return [fileName];

        const storage: STORE.IStorage | null = await STORE.StorageFactory.getInstance();
        if (!storage)
            return null;
        const filePath: string = await storage.stagingFileName(assetVersion.StorageKeyStaging);
        const ZS: ZipFile = new ZipFile(filePath);
        const zipRes: H.IOResults = await ZS.load();
        if (!zipRes.success)
            return null;
        try {
            return await ZS.getJustFiles(null);
        } finally {
            await ZS.close();
        }
    }

    private async appendToWFReport(message: string, isError?: boolean | undefined): Promise<H.IOResults> {
        if (isError)
            RK.logError(RK.LogSection.eWF,'workflow upload error',message, { idWorkflow: this.workflowData.workflow?.idWorkflow },'Workflow.Upload');
        else
            RK.logInfo(RK.LogSection.eWF,'workflow upload status',message, { idWorkflow: this.workflowData.workflow?.idWorkflow },'Workflow.Upload');
        if (!this.workflowReport)
            return { success: true };
        // Record errors as error-level events so the report summary captures them (drives the list Error
        // column for this job-less workflow); everything else stays a plain text line.
        if (isError)
            return this.workflowReport.appendEvent({ ts: new Date().toISOString(), phase: 'ingest',
                code: COMMON.WorkflowReportCode.UploadError, level: 'error', msg: message });
        return this.workflowReport.append(message);
    }

    private async handleError(error: string): Promise<H.IOResults> {
        this.appendToWFReport(error, true);

        this.results = { success: false, error: (this.results.error ? this.results.error + '/n' : '') + error };
        return this.results;
    }

    async getWorkflowObject(): Promise<DBAPI.Workflow | null> {

        // get our constellation
        const wfConstellation: DBAPI.WorkflowConstellation | null = await this.workflowConstellation();
        if(!wfConstellation) {
            RK.logError(RK.LogSection.eWF,'get workflow failed','no constellation found. not initialized?', { idWorkflow: this.workflowData.workflow?.idWorkflow },'Workflow.Upload');
            return null;
        }

        return wfConstellation.workflow;
    }
}
