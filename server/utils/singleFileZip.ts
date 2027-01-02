import * as fs from 'fs-extra';
import * as H from './helpers';
import { IZip, zipFilterResults } from './IZip';

/** Presents one file on disk as a package holding a single entry, so it can be handled like the entries of a zip. */
export class SingleFileZip implements IZip {
    private _filePath: string;
    private _entry: string;

    constructor(filePath: string, entry: string) {
        this._filePath = filePath;
        this._entry = entry;
    }

    async load(): Promise<H.IOResults> {
        return (await fs.pathExists(this._filePath))
            ? { success: true }
            : { success: false, error: `File not found: ${this._filePath}` };
    }

    async add(_fileNameAndPath: string, _inputStream: NodeJS.ReadableStream): Promise<H.IOResults> {
        return { success: false, error: 'Not Implemented' };
    }

    async close(): Promise<H.IOResults> {
        return { success: true };
    }

    async getAllEntries(filter: string | null): Promise<string[]> { return zipFilterResults([this._entry], filter); }
    async getJustFiles(filter: string | null): Promise<string[]> { return zipFilterResults([this._entry], filter); }
    async getJustDirectories(_filter: string | null): Promise<string[]> { return []; }

    async streamContent(entry: string | null): Promise<NodeJS.ReadableStream | null> {
        if (entry !== null && entry !== this._entry)
            return null;
        try {
            return fs.createReadStream(this._filePath);
        } catch {
            return null;
        }
    }

    async uncompressedSize(entry: string): Promise<number | null> {
        if (entry !== this._entry)
            return null;
        try {
            return (await fs.stat(this._filePath)).size;
        } catch {
            return null;
        }
    }
}
