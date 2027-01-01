import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { readImageDimensions } from '../../utils/imageDimensions';

// Header-only dimension reads, and the parser-surface restriction that keeps crafted files in formats
// Packrat never needs (here an ICNS file named .jpg, the known infinite-loop trigger) from being parsed.
describe('Utils: readImageDimensions', () => {
    const mock: string = path.join(__dirname, '../mock');
    let tmpDir: string;

    beforeAll(async () => { tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'packrat-imagedims-')); });
    afterAll(async () => { await fs.rm(tmpDir, { recursive: true, force: true }); });

    const writeTemp = async (name: string, data: Buffer): Promise<string> => {
        const file: string = path.join(tmpDir, name);
        await fs.writeFile(file, data);
        return file;
    };

    test('reads JPEG and PNG dimensions from the header', async () => {
        expect(await readImageDimensions(path.join(mock, 'captures/f1991_46-dataset/camera/f1991_46-1_low-01.jpg')))
            .toEqual({ width: 1000, height: 667, type: 'jpg' });
        expect(await readImageDimensions(path.join(mock, 'parity/model-package/Box_Test_Txr.png')))
            .toEqual({ width: 512, height: 512, type: 'png' });
    });

    test('rejects a crafted ICNS file disguised as .jpg without parsing it', async () => {
        // ICNS header followed by an entry with a zero length
        const icns: Buffer = Buffer.alloc(1024);
        icns.write('icns', 0, 'ascii');
        icns.writeUInt32BE(1024, 4);
        icns.write('ic07', 8, 'ascii');
        icns.writeUInt32BE(0, 12);
        const file: string = await writeTemp('crafted.jpg', icns);

        const started: number = Date.now();
        await expect(readImageDimensions(file)).rejects.toThrow('disabled file type: icns');
        expect(Date.now() - started).toBeLessThan(1000);
    });

    test('rejects other formats Packrat does not read dimensions for', async () => {
        // minimal BMP header (BITMAPINFOHEADER, 2x3)
        const bmp: Buffer = Buffer.alloc(54);
        bmp.write('BM', 0, 'ascii');
        bmp.writeUInt32LE(54, 2);
        bmp.writeUInt32LE(40, 14);
        bmp.writeInt32LE(2, 18);
        bmp.writeInt32LE(3, 22);
        await expect(readImageDimensions(await writeTemp('image.bmp', bmp))).rejects.toThrow('disabled file type: bmp');
    });

    test('rejects empty and non-image files', async () => {
        await expect(readImageDimensions(await writeTemp('empty.png', Buffer.alloc(0)))).rejects.toThrow('Empty file');
        await expect(readImageDimensions(await writeTemp('text.tif', Buffer.from('not an image\n')))).rejects.toThrow('unsupported file type');
    });
});
