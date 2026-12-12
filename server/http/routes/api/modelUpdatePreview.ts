/**
 * GET /api/model/update-preview/:idAssetVersion
 *
 * Describes what ingesting an uploaded file will do to the master model it is a new version of: which
 * of the model's current files it replaces, updates, adds and removes. The client shows this for
 * confirmation before ingest.
 *
 * Response shape: { success, message?, data }. data is null when the upload is not a new version of a
 * master model, in which case there is nothing to confirm.
 */
import * as DBAPI from '../../../db';
import * as STORE from '../../../storage/interface';
import * as H from '../../../utils/helpers';
import { IZip } from '../../../utils/IZip';
import { ASL, LocalStore } from '../../../utils/localStore';
import { isAuthenticated } from '../../auth';
import { Request, Response } from 'express';
import { RecordKeeper as RK } from '../../../records/recordKeeper';
import { Authorization, AUTH_ERROR } from '../../../auth/Authorization';
import { modelPackageIssuesMessage } from '../../../utils/modelPackage';
import { ModelFileRole, ModelUpdateChangeKind, normalizeTextureChannel } from '../../../utils/modelUpdatePlan';
import { buildModelUpdatePlan, ModelUpdatePlan } from '../../../utils/modelUpdatePlanner';

type ModelUpdatePreviewChange = {
    kind: ModelUpdateChangeKind;
    role: ModelFileRole;
    /** the model's current file; null for an added file */
    current: string | null;
    /** the uploaded file; null for a removed file */
    uploaded: string | null;
    /** material channels the file fills, for textures */
    channels: string[];
};

type ModelUpdatePreviewData = {
    idSystemObject: number;
    modelName: string;
    fileName: string;
    changes: ModelUpdatePreviewChange[];
    /** texture files accepted without proof the model uses them */
    unverified: string[];
};

type ModelUpdatePreviewResponse = {
    success: boolean;
    message?: string;
    data?: ModelUpdatePreviewData | null;
};

const generateResponse = (success: boolean, message?: string, data?: ModelUpdatePreviewData | null): ModelUpdatePreviewResponse => ({ success, message, data });

export async function getModelUpdatePreview(req: Request, res: Response): Promise<void> {
    const send = (response: ModelUpdatePreviewResponse): void => { res.status(200).send(JSON.stringify(response)); };

    const LS: LocalStore | undefined = ASL.getStore();
    if (!isAuthenticated(req) || !LS || !LS.idUser) {
        RK.logError(RK.LogSection.eHTTP, 'model update preview failed', 'not authenticated', {}, 'HTTP.Route.ModelUpdatePreview');
        return send(generateResponse(false, 'not authenticated'));
    }

    const idAssetVersion: number = parseInt(req.params.idAssetVersion, 10);
    if (!Number.isFinite(idAssetVersion) || idAssetVersion <= 0)
        return send(generateResponse(false, 'invalid idAssetVersion'));

    const assetVersion: DBAPI.AssetVersion | null = await DBAPI.AssetVersion.fetch(idAssetVersion);
    const asset: DBAPI.Asset | null = assetVersion ? await DBAPI.Asset.fetch(assetVersion.idAsset) : null;
    if (!assetVersion || !asset)
        return send(generateResponse(false, `asset version ${idAssetVersion} not found`));

    // an upload is a new version of a model when the asset it was uploaded against is owned by that model
    const owner: DBAPI.SystemObject | null = asset.idSystemObject ? await DBAPI.SystemObject.fetch(asset.idSystemObject) : null;
    const model: DBAPI.Model | null = owner?.idModel ? await DBAPI.Model.fetch(owner.idModel) : null;
    if (!owner || !model || assetVersion.Ingested || !await model.isMaster())
        return send(generateResponse(true, 'nothing to confirm', null));

    const ctx = Authorization.getContext();
    if (!ctx || !await Authorization.canAccessSystemObject(ctx, owner.idSystemObject))
        return send(generateResponse(false, AUTH_ERROR.ACCESS_DENIED));

    const zip: IZip | null = await STORE.AssetStorageAdapter.openStagedPackage(assetVersion);
    if (!zip)
        return send(generateResponse(false, `unable to read ${assetVersion.FileName}`));

    try {
        const plan: ModelUpdatePlan = await buildModelUpdatePlan(owner.idSystemObject, zip);
        if (plan.inspection.issues.length > 0)
            return send(generateResponse(false, modelPackageIssuesMessage(plan.inspection.issues, assetVersion.FileName.toLowerCase().endsWith('.zip'))));

        const changes: ModelUpdatePreviewChange[] = plan.changes.map(change => ({
            kind: change.kind,
            role: change.role,
            current: change.current?.name ?? null,
            uploaded: change.uploaded?.name ?? null,
            channels: [...new Set((change.uploaded ?? change.current)?.slots.map(slot => normalizeTextureChannel(slot.channel)) ?? [])].sort(),
        }));
        return send(generateResponse(true, 'model update preview', {
            idSystemObject: owner.idSystemObject,
            modelName: model.Name,
            fileName: assetVersion.FileName,
            changes,
            unverified: plan.inspection.unverified,
        }));
    } catch (err) {
        RK.logError(RK.LogSection.eHTTP, 'model update preview failed', H.Helpers.getErrorString(err), { idAssetVersion }, 'HTTP.Route.ModelUpdatePreview');
        return send(generateResponse(false, `unexpected error: ${H.Helpers.getErrorString(err)}`));
    } finally {
        await zip.close();
    }
}
