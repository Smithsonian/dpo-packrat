import * as path from 'path';

/** Roles for which a model may hold only one current file. */
export type ModelFileRole = 'geometry' | 'material';

export interface ModelRoleFile {
    fileName: string;
    role: ModelFileRole;
}

export interface ModelNameMismatch {
    role: ModelFileRole;
    uploaded: string;
    current: string[];
}

const roleLabels: Record<ModelFileRole, string> = {
    geometry: 'Geometry',
    material: 'Material (.mtl)',
};

/** Scene packages are identified by their Voyager scene descriptor. */
export function packageHasSceneFile(files: string[]): boolean {
    return files.some(f => f.toLowerCase().endsWith('.svx.json'));
}

/**
 * Files in a model update package are matched to the model's current assets by file name. A geometry
 * or material file whose name matches none of the model's current files of the same role is added as a
 * new asset next to the old one, leaving the model with two meshes or material libraries. Returns each
 * uploaded file that would do so. Roles the model has no current file for are not checked. Names are
 * compared exactly, since files on the server are case-sensitive.
 */
export function findModelUpdateNameMismatches(uploaded: ModelRoleFile[], current: ModelRoleFile[]): ModelNameMismatch[] {
    const mismatches: ModelNameMismatch[] = [];
    for (const file of uploaded) {
        const currentOfRole: string[] = current.filter(c => c.role === file.role).map(c => path.basename(c.fileName));
        if (currentOfRole.length === 0)
            continue;

        const uploadedName: string = path.basename(file.fileName);
        if (!currentOfRole.includes(uploadedName))
            mismatches.push({ role: file.role, uploaded: uploadedName, current: currentOfRole });
    }
    return mismatches;
}

// Messages use a headline, a blank line, then one detail per line; the client shows the headline as the
// toast and the remainder in its "Details" disclosure.

export function sceneUpdateModelOnlyMessage(modelUrls: string[]): string {
    const headline: string = 'This package contains a model but no scene file (.svx.json). '
        + 'To update the model, use Add Version on the model\'s details page.';
    return modelUrls.length > 0
        ? `${headline}\n\n${modelUrls.map(url => `Model: ${url}`).join('\n')}`
        : headline;
}

export function sceneUpdateMissingSceneFileMessage(): string {
    return 'A scene update must include the scene file (.svx.json).';
}

export function modelUpdateNameMismatchMessage(mismatches: ModelNameMismatch[]): string {
    const headline: string = 'File names in this package do not match the model\'s current files. '
        + 'Rename them to match and re-upload; otherwise they are added next to the existing files instead of replacing them.';
    const details: string = mismatches
        .map(m => `${roleLabels[m.role]} '${m.uploaded}' (current: ${m.current.map(c => `'${c}'`).join(', ')})`)
        .join('\n');
    return `${headline}\n\n${details}`;
}
