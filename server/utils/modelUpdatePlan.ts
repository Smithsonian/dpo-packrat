import * as path from 'path';
import * as mime from 'mime-types';

/**
 * What uploading a new package does to a master model's files. Files that keep their name continue the
 * same asset. Files under a new name are paired with the current file they stand in for: the model file
 * with the model file, the material library with the material library, and each texture with the texture
 * that fills the same material channel. Whatever is left is added or removed.
 */

export type ModelFileRole = 'geometry' | 'material' | 'texture' | 'other';
export type ModelUpdateChangeKind = 'unchanged' | 'updated' | 'replaced' | 'added' | 'removed';

export interface ModelTextureSlot {
    material: string;
    channel: string;
}

export interface ModelPlanFile {
    /** file name without folders, which is what a model's assets are matched on */
    name: string;
    role: ModelFileRole;
    /** the material channels a texture fills; empty when unknown */
    slots: ModelTextureSlot[];
}

export interface ModelUpdateChange<C extends ModelPlanFile = ModelPlanFile, U extends ModelPlanFile = ModelPlanFile> {
    kind: ModelUpdateChangeKind;
    role: ModelFileRole;
    current: C | null;
    uploaded: U | null;
}

const ROLE_ORDER: ModelFileRole[] = ['geometry', 'material', 'texture', 'other'];
const KIND_ORDER: ModelUpdateChangeKind[] = ['replaced', 'updated', 'added', 'removed', 'unchanged'];

const MTL_KEY_CHANNELS: ReadonlyMap<string, string> = new Map([
    ['map_kd', 'diffuse'], ['map_ks', 'specular'], ['map_ka', 'occlusion'], ['map_ke', 'emissive'],
    ['map_bump', 'normal'], ['bump', 'normal'], ['norm', 'normal'], ['map_kn', 'normal'],
    ['map_ns', 'glossiness'], ['map_d', 'opacity'], ['disp', 'displacement'], ['map_disp', 'displacement'],
    ['refl', 'reflection'], ['map_pm', 'metalness'], ['map_pr', 'roughness'], ['map_ao', 'occlusion'],
]);

/** Channel names that mean the same thing for pairing: a bump map and a normal map, ambient and occlusion. */
export function normalizeTextureChannel(channel: string): string {
    const lower: string = channel.trim().toLowerCase();
    switch (lower) {
        case 'bump': return 'normal';
        case 'ambient': return 'occlusion';
        default: return lower;
    }
}

/** The channel an MTL texture statement (e.g. map_Kd) fills; the statement itself when it is not a known one. */
export function textureChannelFromMtlKey(key: string): string {
    return MTL_KEY_CHANNELS.get(key.toLowerCase()) ?? key.toLowerCase();
}

export function modelFileRole(fileName: string, isGeometry: (fileName: string) => boolean): ModelFileRole {
    if (isGeometry(fileName))
        return 'geometry';
    if (path.extname(fileName).toLowerCase() === '.mtl')
        return 'material';
    const mimeType: string | false = mime.lookup(fileName);
    return (mimeType && mimeType.startsWith('image/')) ? 'texture' : 'other';
}

// Ingest matches an uploaded file to an existing asset by file name and asset type; material libraries
// and other files share one asset type.
function matchKey(file: ModelPlanFile): string {
    const typeClass: string = (file.role === 'geometry' || file.role === 'texture') ? file.role : 'other';
    return `${typeClass}|${file.name}`;
}

// Pairs a current file with an uploaded file wherever a key is held by exactly one of each, repeating
// until no key qualifies. Paired files are removed from the lists.
function pairUnique<C extends ModelPlanFile, U extends ModelPlanFile>(current: C[], uploaded: U[],
    keysOf: (file: ModelPlanFile) => string[], pairs: { current: C; uploaded: U }[]): void {
    for (;;) {
        const byKey: Map<string, { current: C[]; uploaded: U[] }> = new Map();
        const bucket = (key: string): { current: C[]; uploaded: U[] } => {
            let entry = byKey.get(key);
            if (!entry) {
                entry = { current: [], uploaded: [] };
                byKey.set(key, entry);
            }
            return entry;
        };
        for (const file of current)
            for (const key of new Set(keysOf(file)))
                bucket(key).current.push(file);
        for (const file of uploaded)
            for (const key of new Set(keysOf(file)))
                bucket(key).uploaded.push(file);

        let paired: boolean = false;
        for (const entry of byKey.values()) {
            if (entry.current.length !== 1 || entry.uploaded.length !== 1)
                continue;
            const currentIndex: number = current.indexOf(entry.current[0]);
            const uploadedIndex: number = uploaded.indexOf(entry.uploaded[0]);
            if (currentIndex < 0 || uploadedIndex < 0)
                continue;   // one side was taken by another key in this pass
            pairs.push({ current: entry.current[0], uploaded: entry.uploaded[0] });
            current.splice(currentIndex, 1);
            uploaded.splice(uploadedIndex, 1);
            paired = true;
        }
        if (!paired)
            return;
    }
}

export async function planModelUpdate<C extends ModelPlanFile, U extends ModelPlanFile>(current: C[], uploaded: U[],
    isIdentical: (current: C, uploaded: U) => Promise<boolean>): Promise<ModelUpdateChange<C, U>[]> {
    const changes: ModelUpdateChange<C, U>[] = [];
    const currentLeft: C[] = [...current];
    const uploadedLeft: U[] = [];

    // files that keep their name continue the same asset
    for (const file of uploaded) {
        const index: number = currentLeft.findIndex(candidate => matchKey(candidate) === matchKey(file));
        if (index < 0) {
            uploadedLeft.push(file);
            continue;
        }
        const match: C = currentLeft[index];
        currentLeft.splice(index, 1);
        changes.push({ kind: await isIdentical(match, file) ? 'unchanged' : 'updated', role: file.role, current: match, uploaded: file });
    }

    // files under a new name are paired with the current file of the same role
    const pairs: { current: C; uploaded: U }[] = [];
    const ofRole = (role: ModelFileRole) => (file: ModelPlanFile): string[] => file.role === role ? [role] : [];
    pairUnique(currentLeft, uploadedLeft, ofRole('geometry'), pairs);
    pairUnique(currentLeft, uploadedLeft, ofRole('material'), pairs);
    const textureKeys = (toKey: (slot: ModelTextureSlot) => string) => (file: ModelPlanFile): string[] =>
        file.role === 'texture' ? file.slots.map(toKey) : [];
    pairUnique(currentLeft, uploadedLeft, textureKeys(slot => `${slot.material.toLowerCase()}|${normalizeTextureChannel(slot.channel)}`), pairs);
    pairUnique(currentLeft, uploadedLeft, textureKeys(slot => normalizeTextureChannel(slot.channel)), pairs);
    pairUnique(currentLeft, uploadedLeft, ofRole('texture'), pairs);
    for (const pair of pairs)
        changes.push({ kind: 'replaced', role: pair.uploaded.role, current: pair.current, uploaded: pair.uploaded });

    for (const file of uploadedLeft)
        changes.push({ kind: 'added', role: file.role, current: null, uploaded: file });
    for (const file of currentLeft)
        changes.push({ kind: 'removed', role: file.role, current: file, uploaded: null });

    const name = (change: ModelUpdateChange<C, U>): string => (change.uploaded ?? change.current)?.name ?? '';
    return changes.sort((a, b) =>
        (ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))
        || (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
        || name(a).localeCompare(name(b)));
}
