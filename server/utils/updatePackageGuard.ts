/** Scene packages are identified by their Voyager scene descriptor. */
export function packageHasSceneFile(files: string[]): boolean {
    return files.some(f => f.toLowerCase().endsWith('.svx.json'));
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
