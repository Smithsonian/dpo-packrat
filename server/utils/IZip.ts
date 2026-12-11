import * as H from './helpers';

export interface IZip {
    load(): Promise<H.IOResults>;
    /** fileNameAndPath should use posix-compliant path separators, i.e. forward slashes */
    add(fileNameAndPath: string, inputStream: NodeJS.ReadableStream): Promise<H.IOResults>;
    close(): Promise<H.IOResults>;
    getAllEntries(filter: string | null): Promise<string[]>;
    getJustFiles(filter: string | null): Promise<string[]>;
    getJustDirectories(filter: string | null): Promise<string[]>;
    /** Pass in null for entry to stream the entire zip */
    streamContent(entry: string | null, doNotLogErrors?: boolean | undefined): Promise<NodeJS.ReadableStream | null>;
    uncompressedSize(entry: string): Promise<number | null>;
}

/**
 * Entries that operating systems and archive tools add on their own: the macOS resource folder and
 * AppleDouble files, Finder metadata, and Windows thumbnail / folder-settings files. They are not part
 * of the package and are never listed or ingested.
 */
export function isZipDebrisEntry(entry: string): boolean {
    const segments: string[] = entry.split('/').filter(segment => segment.length > 0);
    if (segments.some(segment => segment.toUpperCase() === '__MACOSX'))
        return true;
    const name: string = (segments[segments.length - 1] ?? '').toLowerCase();
    return name === '.ds_store' || name === 'thumbs.db' || name === 'desktop.ini' || name.startsWith('._');
}

export function zipFilterResults(entries: string[], filter: string | null): string[] {
    if (!filter)
        return entries;

    const retValue: string[] = [];
    for (const entry of entries)
        if (entry.includes(filter))
            retValue.push(entry);
    return retValue;
}