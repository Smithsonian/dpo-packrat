/* eslint-disable @typescript-eslint/no-explicit-any */
 
/* eslint-disable no-control-regex */
/* eslint-disable no-useless-escape */
import * as L from 'lodash';
import * as path from 'path';
import { Stats } from 'fs';
import * as fs from 'fs-extra';
import { promises as fsp } from 'fs';
import * as crypto from 'crypto';
import { RecordKeeper as RK } from '../records/recordKeeper';

import { Readable, Writable } from 'stream';
import { Request } from 'express';
import { computeGQLQuery } from '../graphql';

import 'json-bigint-patch'; // patch JSON.stringify's handling of BigInt

export type IOResults = {
    success: boolean;
    error?: string;
};

export type IOResultsSized = {
    success: boolean;
    error?: string;
    size: number;
};

export type HashResults = {
    hash: string;
    dataLength: number;
    success: boolean;
    error?: string;
};

export type StatResults = {
    stat: Stats | null;
    success: boolean;
    error?: string;
};

export type IOStatus = {
    state: number;
    message?: string;
    data?: any;
};

export type OpResult = {
    success: boolean,
    message: string,
    data?: any,
};

export enum ProcessState {
    UNDEFINED = 'undefined',
    WAITING = 'waiting',        // in a waiting to be staged/queued
    PENDING = 'pending',        // was initialized and pending execution
    ACTIVE = 'active',          // is working
    PROCESSING = 'processing',  // finished core work and finalizing
    COMPLETED = 'completed',    // finished successfully
    FAILED = 'failed',          // error anywhere during process
    CANCELLED = 'cancelled'     // was the process cancelled by the user
}

export enum ProcessStatus {
    UNDEFINED = 'undefined',
    GOOD = 'good',
    ERROR = 'error',
}

export class Helpers {
    static arraysEqual(input1: any, input2: any): boolean {
        if (!Array.isArray(input1) || ! Array.isArray(input2) || input1.length !== input2.length)
            return false;
        return L.isEqual(input1.sort(), input2.sort());
    }

    static iterablesEqual(input1: Iterable<any>, input2: Iterable<any>): boolean {
        const array1: any[] = [];
        const array2: any[] = [];
        for (const item of input1)
            array1.push(item);
        for (const item of input2)
            array2.push(item);
        return Helpers.arraysEqual(array1, array2);
    }

    // Adapted from  https://github.com/npm/unique-slug/blob/master/index.js
    static randomSlug(): string {
        return (Math.random().toString(16) + '0000000').substr(2, 12) + (Math.random().toString(16) + '0000000').substr(2, 12);
    }

    // Adapted from https://github.com/npm/unique-filename/blob/master/index.js
    static randomFilename(filepath: string, prefix: string): string {
        return path.join(filepath, (prefix ? prefix + '-' : '') + Helpers.randomSlug());
    }

    static generateGUID(): string {
        return crypto.randomUUID();
    }

    // Adapted from https://github.com/sindresorhus/filename-reserved-regex/blob/master/index.js
    static validFilename(filename: string): boolean {
        const bInvalid: boolean = /[<>:"\/\\|?*\x00-\x1F]/g.test(filename) ||               // Windows and Posix
                                  /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(filename);  // Windows
        return !bInvalid;
    }

    /** Normalizes Unicode look-alike characters in filenames to their ASCII equivalents.
     *  Required by Cook: its pipelines (xNormal) fail on non-ASCII filenames, which breaks scene and
     *  download generation. Also avoids DB encoding errors on tables with limited character sets. */
    static sanitizeFilename(filename: string): string {
        return filename
            // Unicode hyphens/dashes → ASCII hyphen-minus (U+002D)
            .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\uFE58\uFE63\uFF0D]/g, '-')
            // Unicode spaces → ASCII space
            .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
            // Smart quotes → ASCII quotes
            .replace(/[\u2018\u2019\u201A\uFF07]/g, '\'')
            .replace(/[\u201C\u201D\u201E\uFF02]/g, '"')
            // Fullwidth parentheses/brackets → ASCII
            .replace(/\uFF08/g, '(').replace(/\uFF09/g, ')')
            .replace(/\uFF3B/g, '[').replace(/\uFF3D/g, ']')
            // Fullwidth period/comma → ASCII
            .replace(/\uFF0E/g, '.').replace(/\uFF0C/g, ',')
            // Fullwidth underscore → ASCII
            .replace(/\uFF3F/g, '_');
    }

    /** Content-Disposition value that carries any filename safely (RFC 6266): an ASCII `filename`
     *  fallback plus the exact UTF-8 name in `filename*`. Raw non-ASCII or control characters in a
     *  header make Node reject the response. */
    static contentDisposition(type: 'attachment' | 'inline', fileName: string): string {
        const fallback: string = Helpers.sanitizeFilename(fileName)
            .replace(/[^\x20-\x7E]/g, '_')
            .replace(/["\\]/g, '_');
        const encoded: string = encodeURIComponent(fileName)
            .replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
        return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
    }

    /** Restores a multipart upload filename to its UTF-8 form.
     *  Browsers send the filename parameter as raw UTF-8 bytes, and the multipart parser (busboy)
     *  surfaces header parameters without a declared charset as one character per byte (latin1).
     *  The bytes are re-read as UTF-8 only when the value is entirely in the latin1 range, contains
     *  at least one non-ASCII byte, and is valid UTF-8; anything else is returned unchanged, so
     *  already-decoded names (including RFC 5987 `filename*` values) pass through as-is. */
    static decodeMultipartFilename(filename: string): string {
        if (!filename)
            return filename;
        const hasHighLatin1: boolean = /[\x80-\xFF]/.test(filename);
        const beyondLatin1: boolean = /[^\x00-\xFF]/.test(filename);
        if (!hasHighLatin1 || beyondLatin1)
            return filename;
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(filename, 'latin1'));
        } catch {
            return filename;
        }
    }

    /** Returns true if the string contains characters outside the ASCII printable range (0x20-0x7E) */
    static containsNonAsciiCharacters(value: string): boolean {
        return /[^\x20-\x7E]/.test(value);
    }

    static async copyFile(nameSource: string, nameDestination: string, allowOverwrite: boolean = true): Promise<IOResults> {
        try {
            await fsp.copyFile(nameSource, nameDestination, allowOverwrite ? 0 : fs.constants.COPYFILE_EXCL);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'copy file failed',this.getErrorString(error),{ nameSource, nameDestination },'Utils.Helpers');
            return { success: false, error: `Unable to copy ${nameSource} to ${nameDestination} (cwd = ${process.cwd()}): ${error}` };
        }
        return { success: true };
    }

    static async moveFile(nameSource: string, nameDestination: string, allowedToFail?: boolean): Promise<IOResults> {
        try {
            await fsp.rename(nameSource, nameDestination);
        } catch (error) /* istanbul ignore next */ {
            if (allowedToFail)
                RK.logWarning(RK.LogSection.eSYS,'move file failed',this.getErrorString(error),{ nameSource, nameDestination },'Utils.Helpers');
            else
                RK.logError(RK.LogSection.eSYS,'move file failed',this.getErrorString(error),{ nameSource, nameDestination },'Utils.Helpers');
            return { success: false, error: `Unable to move ${nameSource} to ${nameDestination}: ${error}` };
        }
        return { success: true };
    }

    static async fileOrDirExists(name: string): Promise<IOResults> {
        try {
            const stats = await fsp.stat(name);
            /* istanbul ignore next */ // executing this code requires something like a symlink/junction point, which I don't want to create just for test coverage
            if (!stats.isFile && !stats.isDirectory)
                return { success: false, error: `${name} does not exist` };
        } catch (error) /* istanbul ignore next */ {
            RK.logDebug(RK.LogSection.eSYS,'file exists check',this.getErrorString(error),{ name },'Utils.Helpers');
            return { success: false, error: `${name} does not exist: ${error}` };
        }
        return { success: true };
    }

    static async ensureFileExists(filename: string): Promise<IOResults> {
        try {
            const fileHandle: fsp.FileHandle = await fsp.open(filename, 'a');
            await fileHandle.close();
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'ensure file exists failed',this.getErrorString(error),{ filename },'Utils.Helpers');
            return { success: false, error: `Unable to ensure existence of ${filename}: ${error}` };
        }
        return { success: true };
    }

    static async initializeFile(source: string | null, dest: string, description: string): Promise<IOResults> {
        let ioResults: IOResults;
        ioResults = await Helpers.fileOrDirExists(dest);
        if (ioResults.success)
            return ioResults;

        RK.logDebug(RK.LogSection.eSYS,'initialize file',`creating: ${dest}`,{ source, description },'Utils.Helpers');
        ioResults = source ? await Helpers.copyFile(source, dest) : await Helpers.ensureFileExists(dest);
        /* istanbul ignore if */
        if (!ioResults.success)
            RK.logError(RK.LogSection.eSYS,'initialize file failed',`cannot create: ${dest}`,{ description },'Utils.Helpers');
        return ioResults;
    }

    static async filesMatch(file1: string, file2: string): Promise<IOResults> {
        let ioResults: IOResults;
        ioResults = await Helpers.fileOrDirExists(file1);
        if (!ioResults.success)
            return ioResults;

        ioResults = await Helpers.fileOrDirExists(file2);
        if (!ioResults.success)
            return ioResults;

        try {
            const file1Buf = await fsp.readFile(file1);
            const file2Buf = await fsp.readFile(file2);
            ioResults.success = file1Buf.equals(file2Buf);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'files match failed',this.getErrorString(error),{ file1, file2 },'Utils.Helpers');
            ioResults.success = false;
            ioResults.error = `Unable to test if files match: ${error}`;
        }
        return ioResults;
    }

    /** Streams fileSize random bytes to stream; returns the sha512 hash on success */
    static async createRandomFile(stream: NodeJS.WritableStream, fileSize: number): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            try {
                const hash = crypto.createHash('sha512');

                let bytesRemaining: number = fileSize;

                do {
                    const chunkSize: number = bytesRemaining > 1024 ? 1024 : bytesRemaining;
                    const buffer = crypto.randomBytes(chunkSize);

                    bytesRemaining -= chunkSize;
                    stream.write(buffer);
                    hash.write(buffer);
                } while (bytesRemaining > 0);

                stream.end();
                stream.on('finish', () => { resolve(hash.digest('hex')); });
                stream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'create random file stream failed',this.getErrorString(err),{ path: stream?.['path'] ?? 'unknown', fileSize },'Utils.Helpers');
                    reject(err);
                });
            } catch (error) /* istanbul ignore next */ {
                RK.logError(RK.LogSection.eSYS,'create random file failed',this.getErrorString(error),{ path: stream?.['path'] ?? 'unknown', fileSize },'Utils.Helpers');
                reject(error);
            }
        });
    }

    static async removeFile(filename: string): Promise<IOResults> {
        try {
            await fsp.unlink(filename);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'remove file failed',this.getErrorString(error),{ filename },'Utils.Helpers');
            return { success: false, error: `Unable to remove file ${filename}: ${error}` };
        }
        return { success: true };
    }

    static async createDirectory(directory: string): Promise<IOResults> {
        try {
            await fsp.mkdir(directory, { recursive: true });
            // if (!fs.existsSync(directory))
            //     fs.mkdirsSync(directory);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'create directory failed',this.getErrorString(error),{ directory },'Utils.Helpers');
            return { success: false, error: `Unable to create directory ${directory}: ${error}` };
        }
        return { success: true };
    }

    static async removeDirectory(directory: string, recursive: boolean = false, logErrors: boolean = true): Promise<IOResults> {
        try {
            await fsp.rmdir(directory, { recursive }); // await fsp.rm(directory, { recursive });
        } catch (error) /* istanbul ignore next */ {
            if (logErrors)
                RK.logError(RK.LogSection.eSYS,'remove directory failed',this.getErrorString(error),{ directory, recursive },'Utils.Helpers');
            return { success: false, error: `Unable to remove directory ${directory}: ${error}` };
        }
        return { success: true };
    }

    static async initializeDirectory(directory: string, description: string): Promise<IOResults> {
        let ioResults: IOResults = await Helpers.fileOrDirExists(directory);
        if (ioResults.success)
            return ioResults;

        RK.logDebug(RK.LogSection.eSYS,'initialize directory',`creating: ${directory}`,{ description },'Utils.Helpers');
        ioResults = await Helpers.createDirectory(directory);
        /* istanbul ignore if */
        if (!ioResults.success)
            RK.logError(RK.LogSection.eSYS,'initialize directory failed',`cannot create: ${directory}`,{ description },'Utils.Helpers');
        return ioResults;
    }

    static async getDirectoryEntriesRecursive(directory: string, maxDepth: number = 32): Promise<string[] | null> {
        const dirEntries: string[] = [];

        try {
            const files: string[] = await fsp.readdir(directory);
            for (const fileName of files) {
                const fullPath: string = path.join(directory, fileName);
                const stats = await fsp.stat(fullPath);
                if (stats.isDirectory()) {
                    if (maxDepth > 0) {
                        const subDirEntries: string[] | null = await Helpers.getDirectoryEntriesRecursive(fullPath, maxDepth - 1);
                        /* istanbul ignore next */
                        if (subDirEntries)
                            for (const subDirEntry of subDirEntries)
                                dirEntries.push(subDirEntry);
                    }
                } else
                    dirEntries.push(fullPath);
            }
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'get directory entries failed',this.getErrorString(error),{ directory, maxDepth },'Utils.Helpers');
            return null;
        }
        return dirEntries;
    }

    static async stat(filePath: string): Promise<StatResults> {
        const res: StatResults = {
            stat: null,
            success: true
        };

        try {
            res.stat = await fsp.stat(filePath);
            res.success = true;
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'stat failed',this.getErrorString(error),{ filePath },'Utils.Helpers');
            res.success = false;
            res.error = JSON.stringify(error);
        }
        return res;
    }

    /** Computes a hash from a file. @param hashMethod Pass in 'sha512' or 'sha1', for example */
    static async computeHashFromFile(filePath: string, hashMethod: string): Promise<HashResults> {
        try {
            return await Helpers.computeHashFromStream(fs.createReadStream(filePath), hashMethod);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'compute file hash failed',this.getErrorString(error),{ filePath, hashMethod },'Utils.Helpers');
            return {
                hash: '',
                dataLength: 0,
                success: false,
                error: `Helpers.computeHashFromFile: ${JSON.stringify(error)}`
            };
        }
    }

    // Adapted from https://stackoverflow.com/questions/33599688/how-to-use-es8-async-await-with-streams
    /** Computes a hash from a stream. @param hashMethod Pass in 'sha512' or 'sha1', for example */
    static async computeHashFromStream(stream: NodeJS.ReadableStream, hashMethod: string): Promise<HashResults> {
        try {
            return new Promise<HashResults>((resolve) => {
                let dataLength: number = 0;
                const hash = crypto.createHash(hashMethod);

                stream.on('data', (chunk: Buffer) => { dataLength += chunk.length; });
                stream.on('end', () => { resolve({ hash: hash.digest('hex'), dataLength, success: true }); });
                stream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'compute stream hash failed',`stream error: ${this.getErrorString(err)}`,{ path: stream?.['path'] ?? 'unknown', hashMethod },'Utils.Helpers');
                    resolve({ hash: '', dataLength: 0, success: false, error: `Helpers.computeHashFromFile() Stream Error ${Helpers.JSONStringify(err)}` });
                });
                stream.pipe(hash);
            });
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'compute stream hash',this.getErrorString(error),{ path: stream?.['path'] ?? 'unknown', hashMethod },'Utils.Helpers');
            return { hash: '', dataLength: 0, success: false, error: `Helpers.computeHashFromFile: ${JSON.stringify(error)}` };
        }
    }

    static computeHashFromString(input: string, hashMethod: string): string {
        const hash: crypto.Hash = crypto.createHash(hashMethod);
        return hash.update(input).digest('hex');
    }

    static async readFileFromStream(stream: NodeJS.ReadableStream): Promise<Buffer | null> {
        try {
            const bufArray: Buffer[] = [];
            return new Promise<Buffer | null>((resolve) => {
                stream.on('data', (chunk: Buffer) => { bufArray.push(chunk); });
                stream.on('end', () => { resolve(Buffer.concat(bufArray)); }); /* istanbul ignore next */
                stream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'read file from stream failed',`stream error: ${this.getErrorString(err)}`,{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
                    resolve(null);
                });
            });
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'read file from stream failed',this.getErrorString(error),{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
            return null;
        }
    }

    static async readFileFromStreamThrowErrors(stream: NodeJS.ReadableStream): Promise<Buffer> {
        try {
            const bufArray: Buffer[] = [];
            return new Promise<Buffer>((resolve, reject) => {
                stream.on('data', (chunk: Buffer) => { bufArray.push(chunk); });
                stream.on('end', () => { resolve(Buffer.concat(bufArray)); }); /* istanbul ignore next */
                stream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'read file from stream with errors failed',`stream error: ${this.getErrorString(err)}`,{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
                    reject();
                });
            });
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'read file from stream with errors failed',this.getErrorString(error),{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
            throw error;
        }
    }

    static async computeSizeOfStream(stream: NodeJS.ReadableStream): Promise<number | null> {
        try {
            let size: number = 0;
            return new Promise<number | null>((resolve) => {
                stream.on('data', (chunk: Buffer) => { size += chunk.length; });
                stream.on('end', () => { resolve(size); }); /* istanbul ignore next */
                stream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'compute stream size failed',`stream error: ${this.getErrorString(err)}`,{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
                    resolve(null);
                });
            });
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'compute stream size failed',this.getErrorString(error),{ path: stream?.['path'] ?? 'unknown' },'Utils.Helpers');
            return null;
        }
    }

    static async writeStreamToFile(readStream: NodeJS.ReadableStream, fileName: string): Promise<IOResults> {
        let writeStream: NodeJS.WritableStream | null = null;
        try {

            // extract the directory from our path and make sure it exists
            const dirName: string = path.dirname(fileName);
            await Helpers.createDirectory(dirName);

            // write our stream to file
            writeStream = await fs.createWriteStream(fileName);
            const retValue: IOResults = await Helpers.writeStreamToStream(readStream, writeStream);
            return retValue;
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'write stream to file failed',this.getErrorString(error),{ path: readStream?.['path'] ?? 'unknown', fileName },'Utils.Helpers');
            return { success: false, error: `Helpers.writeStreamToFile: ${JSON.stringify(error)}` };
        } finally {
            if (writeStream)
                writeStream.end();
        }
    }

    static async writeFileToStream(fileName: string, writeStream: NodeJS.WritableStream): Promise<IOResults> {
        try {
            const readStream: NodeJS.ReadableStream = await fs.createReadStream(fileName);
            return await Helpers.writeStreamToStream(readStream, writeStream);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'write file to stream failed',this.getErrorString(error),{ path: writeStream?.['path'] ?? 'unknown', fileName },'Utils.Helpers');
            return { success: false, error: `Helpers.writeFileToStream: ${JSON.stringify(error)}` };
        }
    }

    // static writeStreamCounter: number = 0;
    static async writeStreamToStream(readStream: NodeJS.ReadableStream, writeStream: NodeJS.WritableStream, waitOnEnd: boolean = false): Promise<IOResults> {
        return Helpers.writeStreamToStreamComputeSize(readStream, writeStream, waitOnEnd);
    }

    static async writeStreamToStreamComputeSize(readStream: NodeJS.ReadableStream, writeStream: NodeJS.WritableStream, waitOnEnd: boolean = false): Promise<IOResultsSized> {
        try {
            return new Promise<IOResultsSized>((resolve) => {
                let size: number = 0;

                readStream.on('data', (chunk: Buffer) => { size += chunk.length; });
                /* istanbul ignore else */
                if (!waitOnEnd) {
                    writeStream.on('finish', () => { resolve({ success: true, size }); }); /* istanbul ignore next */
                    writeStream.on('end', () => { resolve({ success: true, size }); }); /* istanbul ignore next */
                } else {
                    readStream.on('end', () => { resolve({ success: true, size }); });
                    writeStream.on('end', () => { resolve({ success: true, size }); });
                } /* istanbul ignore next */
                readStream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'stream to stream compute size failed',`read stream error: ${this.getErrorString(err)}`,{ readPath: readStream?.['path'] ?? 'unknown', writePath: writeStream?.['path'] ?? 'unknown', size },'Utils.Helpers');
                    resolve({ success: false, error: `readstream error: ${Helpers.JSONStringify(err)}`, size });
                });
                writeStream.on('error', (err) => {
                    RK.logError(RK.LogSection.eSYS,'stream to stream compute size failed',`write stream error: ${this.getErrorString(err)}`,{ readPath: readStream?.['path'] ?? 'unknown', writePath: writeStream?.['path'] ?? 'unknown', size },'Utils.Helpers');
                    resolve({ success: false, error: `writestream error: ${Helpers.JSONStringify(err)}`, size });
                });

                readStream.pipe(writeStream);
            });
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'stream to stream compute size failed',this.getErrorString(error),{ readPath: readStream?.['path'] ?? 'unknown', writePath: writeStream?.['path'] ?? 'unknown' },'Utils.Helpers');
            return { success: false, error: `Helpers.writeFileToStream: ${JSON.stringify(error)}`, size: 0 };
        }
    }

    static destroyReadStream(stream: NodeJS.ReadableStream): void {
        const read: Readable = stream as Readable;
        if (read)
            read.destroy();
    }

    static destroyWriteStream(stream: NodeJS.WritableStream): void {
        const write: Writable = stream as Writable;
        if (write)
            write.destroy();
    }

    static async writeJsonAndComputeHash(dest: string, obj: any, hashMethod: string, replacer: any | null = null): Promise<HashResults> {
        try {
            if (!replacer)
                await fs.writeJson(dest, obj);
            else
                await fs.writeJson(dest, obj, { replacer });
            return await Helpers.computeHashFromFile(dest, hashMethod);
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'write JSON and compute hash failed',this.getErrorString(error),{ destination: dest, hashMethod },'Utils.Helpers');
            return { hash: '', dataLength: 0, success: false, error: JSON.stringify(error) };
        }
    }

    static async sleep(ms: number): Promise<void> {
        return new Promise((resolve) => {
            setTimeout(resolve, ms);
        });
    }

    /** dateString is in UTC by default, unless otherwise specified in the string itself */
    static convertStringToDate(dateString: string): Date | null {
        try {
            const date: Date = new Date(dateString);
            return isNaN(date.getTime()) ? null : date;
        } catch (error) /* istanbul ignore next */ {
            RK.logError(RK.LogSection.eSYS,'convert string to date failed',this.getErrorString(error),{ dateString },'Utils.Helpers');
            return null;
        }
    }

    static convertDateToString(date: Date): string {
        // resulting format is <year>-<month>-<day>. example: 2024-07-24
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0'); // Months are zero-based
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    static convertFileSizeToString(numBytes: number, format: 'TB' | 'GB' | 'MB' | 'KB', label: boolean = true): string {
        if (numBytes < 0)
            return 'Error: -1';

        const units = {
            TB: 1e12, // 1 Terabyte = 10^12 bytes
            GB: 1e9,  // 1 Gigabyte = 10^9 bytes
            MB: 1e6,  // 1 Megabyte = 10^6 bytes
            KB: 1e3   // 1 Kilobyte = 10^3 bytes
        };

        if (!(format in units))
            return `Invalid: ${format}`;

        const converted = numBytes / units[format];
        const result = converted.toFixed(2)+((label===true)?` ${format}`:'');
        return result;
    }

    static safeNumber(value: any): number | null {
        if (value == null)
            return null;
        return parseFloat(value);
    }

    static safeBoolean(value: any): boolean | null {
        if (value == null)
            return null;
        return value ? true : false;
    }

    static safeString(value: any): string | null {
        if (value == null)
            return null;
        if (typeof(value) === 'string')
            return value;
        return null;
    }

    static safeDate(value: any): Date | null {
        if (value == null)
            return null;
        if (!isNaN(value) && value instanceof Date)
            return value;
        if (typeof(value) !== 'string')
            return null;
        const timestamp: number = Date.parse(value);
        return isNaN(timestamp) ? null : new Date(timestamp);
    }

    static safeRound(input: number | null, precision: number = 10): number | null {
        if (input === null)
            return null;
        return parseFloat(input.toFixed(precision));
    }

    static JSONParse(input: any): any {
        if(typeof(input) === 'string') {
            try {
                const json = JSON.parse(input);
                return json;
            } catch(error) {
                RK.logError(RK.LogSection.eSYS,'JSON parse failed',this.getErrorString(error),{ input },'Utils.Helpers');
                return undefined;
            }
        }
        return input;
    }
    static safeJSONParse(input: any): any {
        if(typeof(input)==='string') {
            try {
                // Pre-process large numbers in the raw JSON string
                const processedJson = this.JSONRemoveLargeNumbers(input);
                if(processedJson==='')
                    throw new Error('failed to process large numbers');

                // Parse the cleaned JSON string with a reviver
                const json = JSON.parse(processedJson, (_key, value) => {
                    if (typeof value === 'string' && !isNaN(Number(value))) {
                        return Number(value); // Convert back to number after parsing
                    }
                    return value;
                });
                return json;
            } catch (error) {
                RK.logError(RK.LogSection.eSYS,'safe JSON parse failed',this.getErrorString(error),{ input },'Utils.Helpers');
                return undefined;
            }
        }
        return input;
    }

    static JSONStringify(obj: any): string {
        return JSON.stringify(obj, Helpers.saferStringify);
    }

    /** Stringifies Maps, Sets, streams (sort of); BigInts are handled by json-bigint-patch */
    static saferStringify(_key: any, value: any): any {
        if (value == null)
            return value;
        // if (typeof value === 'bigint')
        //     return value.toString();
        if (value instanceof Map)
            return [...value];
        if (value instanceof Set)
            return [...value];
        if (value instanceof Date)
            return value.toISOString();
        if (value.pipe && typeof (value.pipe) === 'function')
            return 'stream';
        return value;
    }

    /** Stringifies Database Rows, removing *Orig keys */
    static stringifyDatabaseRow(key: any, value: any): any {
        /* istanbul ignore else */
        if (typeof key === 'string') {
            if (key.endsWith('Orig'))
                return undefined;
        }
        return Helpers.saferStringify(key, value);
    }

    static JSONRemoveLargeNumbers(jsonString: string): string {
        try {
            const result = jsonString.replace(/-?\d+\.\d+e[+-]?\d+/gi, (match) => {
                const num = Number(match);
                // console.log(`🔹 Replacing: ${match} -> ${num}`);

                if (isNaN(num))
                    return match; // Leave it untouched if it's not a valid number

                // Clamp extreme values and wrap them in quotes for later processing
                return num > Number.MAX_VALUE ? `"${Number.MAX_VALUE}"`
                    : num < -Number.MAX_VALUE ? `"${-Number.MAX_VALUE}"`
                        : `"${num}"`; // Convert number to string to reprocess later
            });
            return result;
        } catch(error) {
            RK.logError(RK.LogSection.eSYS,'JSON remove large numbers failed',this.getErrorString(error),{ jsonString },'Utils.Helpers');
            return '';
        }
    }

    /* c.f. https://coderwall.com/p/ostduq/escape-html-with-javascript */
    static escapeHTMLEntity(input: string): string {
        return input.replace(/[&<>"'\/]/g, function (s) {
            const entityMap = {
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                '\'': '&#39;',
                '/': '&#x2F;'
            };
            return entityMap[s];
        });
    }

    static computeHref(path: string, anchor: string): string {
        if (!path)
            return anchor;
        return `<a href='${path}'>${Helpers.escapeHTMLEntity(anchor)}</a>`;
    }

    static validFieldId(value: any): boolean {
        if (typeof value === 'number' && value > 0 && value < 2147483648) return true;
        return false;
    }

    static getStackTrace(label: string = 'Capture Stack'): string {
        try {
            throw new Error(label);
        } catch (error) {
            return (error as Error).stack || `${label}: No stack trace available`;
        }
    }

    /** Copy of request headers with credentials (cookies, authorization) replaced, safe to log. */
    static redactHeaders(headers: Record<string, unknown>): Record<string, unknown> {
        const redacted: Record<string, unknown> = { ...headers };
        for (const key of ['cookie', 'set-cookie', 'authorization', 'proxy-authorization', 'x-api-key'])
            if (key in redacted)
                redacted[key] = '[redacted]';
        return redacted;
    }

    /** Shallow copy of a request body with password fields replaced, safe to log. */
    static redactBody(body: Record<string, unknown>): Record<string, unknown> {
        const redacted: Record<string, unknown> = { ...body };
        for (const key of Object.keys(redacted))
            if (/pass(word)?|secret|token/i.test(key))
                redacted[key] = '[redacted]';
        return redacted;
    }

    static cleanExpressRequest(req: any, includeBody: boolean = true, reduceHeaders: boolean = false, minimized: boolean = false): any {
        // returns a JSON object holding properties that can be easily used with console.log.
        // feeding a standard Request to console causes a stack overflow due to circular dependencies.
        if (!req || typeof req !== 'object') {
            return {
                method: 'UNKNOWN',
                url: 'UNKNOWN',
                headers: {},
                params: {},
                query: {},
                body: {},
                ip: 'UNKNOWN',
            };
        }

        // extract meaningful info from request ignoring cyclic dependencies
        const result: Record<string, any> = {
            method: req.method || 'UNKNOWN',
            url: req.url || 'UNKNOWN',
            headers: req.headers && typeof req.headers === 'object' ? Helpers.redactHeaders(req.headers) : {},
            params: req.params && typeof req.params === 'object' ? req.params : {},
            query: req.query && typeof req.query === 'object' ? req.query : {},
            body: req.body && typeof req.body === 'object' ? Helpers.redactBody(req.body) : {},
            ip: ((req.ip || 'UNKNOWN')==='::1') ? 'LocalHost' : req.ip,
        };

        // include the body or not
        if(includeBody===false)
            delete result.body;

        // if we want to reduce our headers, include only core fields
        if(reduceHeaders===true) {
            const allowedHeaders = [
                'host',
                'keep-alive',
                'content-length',
                'content-type',
                'origin',
                'referer',
            ];

            result.headers = allowedHeaders.reduce((filtered, key) => {
                if (Object.prototype.hasOwnProperty.call(result.headers, key)) {
                    filtered[key] = result.headers[key];
                }
                return filtered;
            }, {});
        }

        // if we're a GraphQL request we need to dig a little further to get a meaningful name
        if(req.originalUrl.includes('graphql')) {
            const queryGQL = computeGQLQuery(req);
            if(queryGQL && queryGQL !== '__schema') {
                // need to collapse the whitespace
                result.url += '/' + this.collapseWhitespace(queryGQL);
                result.params = { ...result.params, variables: req.body.variables };
            } else {
                // special handling since upload/download sdon't have the graphql
                // prefix in their url but are fundamentally graphql requests
                result.url += '/' + (req.path+'\Unknown');
            }
        }

        // if we want minimal output, then we simplify
        if(minimized)
            return {
                method: result.method,
                url: result.url,
                params: result.params,
                headers: result.headers
            };
        else
            return result;
    }

    static collapseWhitespace(str: string): string {
        return str
            // replace all runs of CR/LF with a single space
            .replace(/[\r\n]+/g, ' ')
            // collapse any remaining runs of whitespace into a single space
            .replace(/\s+/g, ' ')
            .trim();
    }

    static showAllCharactersWithEscapes(input: string): string {
        // routine to display all characters in a string. Helpful for debugging
        // generated strings that may have escape characters, colorization, etc.
        return input.split('').map(char => {
            const charCode = char.charCodeAt(0);

            // Handle known control characters
            switch (charCode) {
                case 9:
                    return '\\t'; // Tab character
                case 10:
                    return '\\n'; // Newline character
                case 13:
                    return '\\r'; // Carriage return
                case 27:
                    return '\\x1b'; // Escape character
                default:
                    // For characters outside the printable ASCII range, use \xHH for hex representation
                    if (charCode < 32 || charCode > 126) {
                        return `\\x${charCode.toString(16).padStart(2, '0')}`; // Escape as \xHH
                    } else {
                        return char; // Return printable characters as is
                    }
            }
        }).join('');
    }

    static clampNumber(value: number): number {
        // clamp numbers to accepted ranges
        if (Number.isInteger(value)) {
            // For integers: Clamp between MIN_SAFE_INTEGER and MAX_SAFE_INTEGER
            return Math.max(Number.MIN_SAFE_INTEGER, Math.min(value, Number.MAX_SAFE_INTEGER));
        } else {
            // For floats: Clamp within Number.MAX_VALUE and MIN_VALUE (avoid Infinity)
            if (value > Number.MAX_VALUE) return Number.MAX_VALUE;
            if (value < -Number.MAX_VALUE) return -Number.MAX_VALUE;
            return value; // Return valid float as-is
        }
    }

    static removeEmptyFields<T extends Record<string, any>>(input: T): Partial<T> {
        const output: Partial<T> = {};

        for (const [key, value] of Object.entries(input)) {
            if (
                value === null ||
                value === undefined ||
                (typeof value === 'string' && value.trim() === '') ||
                (Array.isArray(value) && value.length === 0)
            ) {
                continue; // Skip empty fields
            }

            output[key as keyof T] = value;
        }

        return output;
    }

    static extractProperties(obj: any): any {
        return Object.fromEntries(
            Object.entries(obj).filter(([_, v]) => typeof v !== 'function')
        );
    }

    // errors
    static getErrorString = (error: any) => {
        // Check if the error is an instance of Error and has a message
        if (error instanceof Error) {
            // check if has code too and append to message
            if('code' in error && error.code === 'ENOENT')
                return `${error.code}: ${error.message}`;
            return error.message;
        }

        // Handle common GraphQL error format
        if (error?.errors && Array.isArray(error.errors)) {
            // Return the first error message in the GraphQL errors array, or join all messages
            return error.errors.map((e: any) => e.message || 'Unknown error').join('; ');
        }

        // Handle Prisma errors (e.g., PrismaClientKnownRequestError)
        if (error?.meta && error?.message) {
            return `Prisma error: ${error.message}`;
        }

        // Handle Solr errors (Solr may have nested messages under responseHeader or error)
        if (error?.responseHeader || error?.error) {
            return error?.error?.msg || error?.error?.message || 'Unknown Solr error';
        }

        // Fallback to a string representation of the error
        return String(error);
    };
    static getNetworkError = (code: string, status: number) => {
        let message = '';

        switch(code) {
            case 'ECONNABORTED': 	message = 'request timed out'; break;
            case 'ENOTFOUND':		message = 'server hostname not found'; break;
            case 'EAI_AGAIN':		message = 'DNS lookup error'; break;
            case 'ECONNREFUSED':	message = 'connection refused'; break; 	 // if server is offline, but coming back online
            case 'ETIMEDOUT':		message = 'connection timed out'; break;
            case 'ENETUNREACH':		message = 'local network issue'; break;
            case 'ECONNRESET': 		message = 'host closed connection'; break; // remote host forced the connection closed
            case 'EPIPE':			message = 'attempt to write to closed connection'; break;
            case 'ERR_NETWORK':
            case 'ENETDOWN':		message = 'network is down'; break;

            default:
                return { success: false, message: 'unretryable network error', data: { error: code, status, retry: false } };
        }

        if(status >= 500 && status < 600)
            message += `(${status})`;

        return { success: true, message, data: { retry: true } };
    };

    // Express
    static getUserDetailsFromRequest = (req: Request): { id: number | null, name: string, email: string, isActive: boolean, ip: string } => {
        // helper routine to extract meaningful user information from a request (if it exists)
        const user = req.user as {
            id?: number | string;
            idUser?: number | string;
            Name?: string;
            EmailAddress?: string;
            Active?: boolean | string;
        } || null;
        if(!user)
            return { id: null, name: '', email: '', isActive: false, ip: '0.0.0.0' };


        const id = Number(user.id ?? user.idUser ?? null);
        const ip = req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() || req.socket.remoteAddress || '0.0.0.0';
        const name: string = user.Name ?? '';
        const email: string = user.EmailAddress ?? '';
        const isActive: boolean = user.Active === true || user.Active === 'true';

        return { id, name, email, isActive, ip: (ip==='::1') ? '127.0.0.1' : ip };
    };
}