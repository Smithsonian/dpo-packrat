import * as path from 'path';
import * as DBAPI from '../db';
import * as CACHE from '../cache';
import * as H from './helpers';
import { IZip } from './IZip';
import { OCFLDigestAlgorithm } from '../storage/impl/LocalStorage/SharedTypes';
import { inspectModelPackage, modelPackageSourceFromZip, ModelPackageInspection } from './modelPackage';
import { modelFileRole, ModelPlanFile, ModelTextureSlot, ModelUpdateChange, planModelUpdate, textureChannelFromMtlKey } from './modelUpdatePlan';

/** A file in the model's current version. */
export interface CurrentModelFile extends ModelPlanFile {
    idAsset: number;
    idAssetVersion: number;
    size: number;
    hash: string;
}

/** A file in the uploaded package. */
export interface UploadedModelFile extends ModelPlanFile {
    /** the file's path inside the package */
    entry: string;
}

export interface ModelUpdatePlan {
    inspection: ModelPackageInspection;
    changes: ModelUpdateChange<CurrentModelFile, UploadedModelFile>[];
}

const isGeometry = (fileName: string): boolean => CACHE.VocabularyCache.mapModelFileByExtensionID(fileName) !== undefined;

// The material channels a current file fills, from the model's stored inspection results.
async function currentTextureSlots(idAsset: number): Promise<ModelTextureSlot[]> {
    const slots: ModelTextureSlot[] = [];
    for (const uvMap of await DBAPI.ModelMaterialUVMap.fetchFromAsset(idAsset) ?? []) {
        for (const channel of await DBAPI.ModelMaterialChannel.fetchFromModelMaterialUVMap(uvMap.idModelMaterialUVMap) ?? []) {
            const vocabulary: DBAPI.Vocabulary | undefined = channel.idVMaterialType
                ? await CACHE.VocabularyCache.vocabulary(channel.idVMaterialType) : undefined;
            const name: string | null = vocabulary?.Term ?? channel.MaterialTypeOther;
            if (!name)
                continue;
            const material: DBAPI.ModelMaterial | null = await DBAPI.ModelMaterial.fetch(channel.idModelMaterial);
            slots.push({ material: material?.Name ?? '', channel: name });
        }
    }
    return slots;
}

async function currentModelFiles(idSystemObjectModel: number): Promise<CurrentModelFile[]> {
    const files: CurrentModelFile[] = [];
    for (const assetVersion of await DBAPI.AssetVersion.fetchLatestFromSystemObject(idSystemObjectModel) ?? []) {
        const asset: DBAPI.Asset | null = await DBAPI.Asset.fetch(assetVersion.idAsset);
        if (!asset)
            continue;
        const role = modelFileRole(asset.FileName, isGeometry);
        files.push({
            name: asset.FileName,
            role,
            slots: role === 'texture' ? await currentTextureSlots(asset.idAsset) : [],
            idAsset: asset.idAsset,
            idAssetVersion: assetVersion.idAssetVersion,
            size: Number(assetVersion.StorageSize),
            hash: assetVersion.StorageHash,
        });
    }
    return files;
}

function uploadedModelFiles(inspection: ModelPackageInspection): UploadedModelFile[] {
    return inspection.files.map(entry => {
        const role = modelFileRole(entry, isGeometry);
        const slots: ModelTextureSlot[] = inspection.references
            .filter(reference => reference.resolved === entry && reference.key)
            .map(reference => ({ material: reference.material ?? '', channel: textureChannelFromMtlKey(reference.key ?? '') }));
        return { name: path.posix.basename(entry), role, slots, entry };
    });
}

/**
 * Compares an opened upload against the current files of the model it updates. A file that keeps its
 * name is unchanged only when its size and content hash both match the current version.
 */
export async function buildModelUpdatePlan(idSystemObjectModel: number, zip: IZip): Promise<ModelUpdatePlan> {
    const inspection: ModelPackageInspection = await inspectModelPackage(await modelPackageSourceFromZip(zip, isGeometry));
    const isIdentical = async (current: CurrentModelFile, uploaded: UploadedModelFile): Promise<boolean> => {
        if (await zip.uncompressedSize(uploaded.entry) !== current.size)
            return false;
        const stream: NodeJS.ReadableStream | null = await zip.streamContent(uploaded.entry);
        if (!stream)
            return false;
        const hashResults: H.HashResults = await H.Helpers.computeHashFromStream(stream, OCFLDigestAlgorithm);
        return hashResults.success && hashResults.hash === current.hash;
    };

    const changes = await planModelUpdate(await currentModelFiles(idSystemObjectModel), uploadedModelFiles(inspection), isIdentical);
    return { inspection, changes };
}
