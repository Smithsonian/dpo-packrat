import * as fs from 'fs/promises';
import { disableTypes, imageSize, types } from 'image-size';

/**
 * Header-only image dimension reader. All image-size use goes through this module so its parser
 * surface stays limited to the formats Packrat ingests.
 *
 * - Only the first 512 KB of a file is read, so file size does not affect memory use.
 * - Parsing is synchronous inside image-size, so a parser defect could block the event loop for every
 *   request. Formats Packrat never needs dimensions for are disabled; a file whose content is one of them
 *   (whatever its extension) is rejected before parsing.
 */
type ImageSizeType = (typeof types)[number];

export const IMAGE_DIMENSION_TYPES: ReadonlySet<ImageSizeType> = new Set<ImageSizeType>(['jpg', 'png', 'tiff', 'gif', 'webp']);

// every type image-size knows, minus the allowed set (a format added by a future image-size release stays disabled)
disableTypes(types.filter(type => !IMAGE_DIMENSION_TYPES.has(type)));

const MAX_HEADER_BYTES: number = 512 * 1024;

export interface ImageDimensions {
    width: number;
    height: number;
    type: string;
}

/** Reads width/height from an image file's header. Throws for unreadable, empty, unsupported or malformed files. */
export async function readImageDimensions(filePath: string): Promise<ImageDimensions> {
    const handle = await fs.open(filePath, 'r');
    try {
        const { size } = await handle.stat();
        if (size <= 0)
            throw new Error('Empty file');
        const header: Uint8Array = new Uint8Array(Math.min(size, MAX_HEADER_BYTES));
        await handle.read(header, 0, header.length, 0);
        const result = imageSize(header);
        return { width: result.width, height: result.height, type: result.type ?? '' };
    } finally {
        await handle.close();
    }
}
