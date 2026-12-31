import { IExtractor, IExtractorResults } from './IExtractor';
import * as H from '../utils/helpers';
import * as COMMON from '@dpo-packrat/common';
import { RecordKeeper as RK } from '../records/recordKeeper';

import path from 'path';
import { ExifTool, Tags } from 'exiftool-vendored';
import tmp from 'tmp-promise';
import { readImageDimensions } from '../utils/imageDimensions';

const exiftoolRetryLimit: number = 3;

export class ExtractorImageExiftool implements IExtractor  {
    static exiftool: ExifTool = new ExifTool();
    static exiftoolInit: boolean = false;

    async initialize(): Promise<IExtractorResults> {
        return await this.initializeExiftools();
    }

    fileTypeHandled(fileName: string): boolean {
        const extension: string = path.extname(fileName).toLowerCase();
        return ExifToolExtensions.has(extension);
    }

    async extractMetadata(fileName: string, inputStream?: NodeJS.ReadableStream | undefined): Promise<IExtractorResults> {
        // LOG.info(`ExtractorImageExiftool.extractMetadata(${fileName}, ${inputStream ? 'with stream' : 'without stream'})`, LOG.LS.eMETA);
        const metadata: Map<string, string> = new Map<string, string>();  // Map of metadata name -> value
        let tempFile: tmp.FileResult | null = null;
        for (let retryCount: number = 0; retryCount < exiftoolRetryLimit; retryCount++) {
            try {
                let fileNameToParse: string = fileName;
                if (inputStream) {
                    const extension: string = path.extname(fileName);
                    tempFile = await tmp.file({ mode: 0o666, postfix: extension });

                    const results: H.IOResults = await H.Helpers.writeStreamToFile(inputStream, tempFile.path); /* istanbul ignore next */
                    if (!results.success) {
                        RK.logError(RK.LogSection.eMETA,'extract metadata failed',`unable to create temp file: ${results.error}`,{ fileName, tempPath: tempFile.path },'Metadata.Extractor.ImageEXIFTool');
                        return results;
                    }
                    fileNameToParse = tempFile.path;
                }

                const extractions: Tags | null = await ExtractorImageExiftool.exiftool.read(fileNameToParse); // istanbul ignore next
                if (extractions.errors && extractions.errors.length > 0)
                    RK.logWarning(RK.LogSection.eMETA,'extract metadata','encountered issues',{ fileName, errors: extractions.errors },'Metadata.Extractor.ImageEXIFTool');

                for (const [name, valueU] of Object.entries(extractions)) {
                    switch (name) { // skip attributes that are not themselves tags:
                        case 'errors':
                        case 'warnings':
                        case 'Error':
                        case 'Warning':
                        case 'SourceFile':
                        case 'tz':
                        case 'tzSource':
                        case 'zone':
                        case 'zoneSource':
                            continue;
                    }

                    let value: string;
                    if (typeof(valueU) === 'string')
                        value = valueU;
                    else if (typeof(valueU) === 'number')
                        value = valueU.toString(); /* istanbul ignore next */
                    else if (valueU instanceof Date)
                        value = valueU.toISOString();
                    else if (typeof(valueU) === 'object')
                        value = JSON.stringify(valueU, H.Helpers.saferStringify);
                    else
                        value = String(valueU); /* istanbul ignore next */

                    if (metadata.has(name))
                        RK.logWarning(RK.LogSection.eMETA,'extract metadata',`already has value for ${name}`,{ fileName },'Metadata.Extractor.ImageEXIFTool');
                    metadata.set(name, value);
                }

                // If our exif/iptc/jfif info does not contain height & width, read them from the image header:
                /* istanbul ignore next */
                if (!metadata.has('ImageHeight') || !metadata.has('ImageWidth')) {
                    const dimensions = await readImageDimensions(fileNameToParse);
                    if (dimensions.height)
                        metadata.set('ImageHeight', dimensions.height.toString());
                    if (dimensions.width)
                        metadata.set('ImageWidth', dimensions.width.toString());
                }

                return { success: true, metadata };
            } catch (err) /* istanbul ignore next */ {
                if (this.testErrorForUnsupportedFileType(tempFile?.path, err)) {
                    RK.logError(RK.LogSection.eMETA,'extract metadata failed',`unable to extract metadata from file: ${err}`,{ fileName, tempPath: tempFile?.path },'Metadata.Extractor.ImageEXIFTool');
                    return { success: false, error: `Exiftool is unable to extract metadata from file ${tempFile?.path}` };
                }

                RK.logError(RK.LogSection.eMETA,'extract metadata failed',`exception: ${err}`,{ fileName, tempPath: tempFile?.path },'Metadata.Extractor.ImageEXIFTool');
                const res: H.IOResults = (err instanceof Error) ? await this.handleExiftoolException(err) : { success: false, error: 'Unknown error' };
                if (!res.success)
                    return res;
            } finally {
                if (tempFile)
                    await tempFile.cleanup();
            }

        }
        return { success: false, error: 'ExtractorImageExiftool.extractMetadata failed' };
    }

    private testErrorForUnsupportedFileType(tempFilePath: string | undefined, err: any): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
        const errObj: Error | null = err instanceof Error ? err : null;
        if (!errObj)
            return false;

        return tempFilePath !== undefined && path.extname(tempFilePath) === '.m4a' && errObj.message.includes('unsupported file type');
    }

    eMetadataSource(): COMMON.eVocabularyID | null {
        return COMMON.eVocabularyID.eMetadataMetadataSourceImage;
    }

    private async initializeExiftools(): Promise<IExtractorResults> {
        for (let retryCount: number = 0; retryCount < exiftoolRetryLimit; retryCount++) {
            try {
                if (!ExtractorImageExiftool.exiftoolInit) {
                    const exiftoolVersion: string = await ExtractorImageExiftool.exiftool.version();
                    RK.logInfo(RK.LogSection.eMETA,'initialize success',`using exiftool version ${exiftoolVersion}`,{},'Metadata.Extractor.ImageEXIFTool');
                    ExtractorImageExiftool.exiftoolInit = true;
                }
                break;
            } catch (err) {
                RK.logError(RK.LogSection.eMETA,'initialize failed',`exception: ${err}`,{},'Metadata.Extractor.ImageEXIFTool');
                const res: IExtractorResults = (err instanceof Error) ? await this.handleExiftoolException(err) : { success: false, error: 'Unknown error' };
                if (!res.success)
                    return res;
            }
        }
        return { success: true };
    }

    private async handleExiftoolException(err: Error): Promise<IExtractorResults> {
        const error: string = 'ExtractorImageExiftool exiftool exception';

        const errMessage: string = H.Helpers.safeString(err.message) ?? '';
        if (errMessage.indexOf('BatchCluster has ended, cannot enqueue') > -1) {
            RK.logInfo(RK.LogSection.eMETA,'restarting EXIF tool',undefined,{},'Metadata.Extractor.ImageEXIFTool');
            await ExtractorImageExiftool.exiftool.end();
            ExtractorImageExiftool.exiftool = new ExifTool();
            return { success: true, error }; // true -> retry
        } else
            return { success: false, error };
    }
}

// List below taken from https://exiftool.org/#supported on 8/4/2021
const ExifToolExtensions: Set<string> = new Set<string>([
    '.360',
    '.3fr',
    '.3g2',
    '.3gp',
    '.3gp2',
    '.3gpp',
    '.aax',
    '.ai',
    '.ait',
    '.arq',
    '.arw',
    '.asf',
    '.avi',
    '.avif',
    '.bpg',
    '.btf',
    '.ciff',
    '.cr2',
    '.cr3',
    '.crm',
    '.crw',
    '.cs1',
    '.dcp',
    '.dcr',
    '.divx',
    '.djv',
    '.djvu',
    '.dng',
    '.doc',
    '.dot',
    '.dvb',
    '.dvr-ms',
    '.eps',
    '.epsf',
    '.erf',
    '.exv',
    '.f4a',
    '.f4b',
    '.f4p',
    '.f4v',
    '.fff',
    '.fla',
    '.flif',
    '.flv',
    '.fpx',
    '.gif',
    '.gpr',
    '.hdp',
    '.heic',
    '.heif',
    '.hif',
    '.icc',
    '.icm',
    '.iiq',
    '.ind',
    '.indd',
    '.indt',
    '.insp',
    '.insv',
    '.inx',
    '.j2c',
    '.j2k',
    '.jng',
    '.jp2',
    '.jpc',
    '.jpe',
    '.jpeg',
    '.jpf',
    '.jpg',
    '.jpm',
    '.jpx',
    '.jxl',
    '.jxr',
    '.k25',
    '.kdc',
    '.la',
    '.lrv',
    '.m4a',
    '.m4b',
    '.m4p',
    '.m4v',
    '.max',
    '.mef',
    '.mie',
    '.mif',
    '.miff',
    '.mng',
    '.mos',
    '.mov',
    '.mp4',
    '.mpo',
    '.mqv',
    '.mrw',
    '.nef',
    '.nrw',
    '.odi',
    '.odp',
    '.ods',
    '.odt',
    '.ofr',
    '.orf',
    '.ori',
    '.pac',
    '.pct',
    '.pdf',
    '.pef',
    '.pict',
    '.png',
    '.pot',
    '.pps',
    '.ppt',
    '.ps',
    '.psb',
    '.psd',
    '.psdt',
    '.qif',
    '.qt',
    '.qti',
    '.qtif',
    '.raf',
    '.raw',
    '.rif',
    '.riff',
    '.rw2',
    '.rwl',
    '.rwz',
    '.sr2',
    '.srf',
    '.srw',
    '.swf',
    '.thm',
    '.tif',
    '.tiff',
    '.vrd',
    '.vsd',
    '.wav',
    '.wdp',
    '.webp',
    '.wma',
    '.wmv',
    '.wv',
    '.x3f',
    '.xcf',
    '.xls',
    '.xlt',
    '.xmp',
]);