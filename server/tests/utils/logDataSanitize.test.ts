import { Readable } from 'stream';
import { stripCircular } from '../../records/utils/utils';

describe('log entry sanitizing (stripCircular)', () => {
    test('streams are reduced to a marker instead of their buffered contents', () => {
        const stream: Readable = Readable.from([Buffer.from('file contents that must not be logged')]);
        const result = stripCircular({ fileName: 'model.obj', readStream: stream });
        expect(result).toEqual({ fileName: 'model.obj', readStream: '[Stream]' });
    });

    test('buffers and typed arrays are reduced to their size', () => {
        const result = stripCircular({ buffer: Buffer.alloc(227), bytes: new Uint8Array(16), raw: new ArrayBuffer(8) });
        expect(result).toEqual({ buffer: '[Buffer 227 bytes]', bytes: '[Uint8Array 16 bytes]', raw: '[ArrayBuffer 8 bytes]' });
    });

    test('circular references are still replaced and plain data passes through', () => {
        const entry: Record<string, unknown> = { idJobRun: 14, files: ['a.obj', 'a.mtl'], nested: { ok: true } };
        entry.self = entry;
        const result = stripCircular(entry) as Record<string, unknown>;
        expect(result.self).toBe('[Circular]');
        expect(result.idJobRun).toBe(14);
        expect(result.files).toEqual(['a.obj', 'a.mtl']);
        expect(result.nested).toEqual({ ok: true });
    });
});
