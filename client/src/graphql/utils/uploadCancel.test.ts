/* eslint-disable @typescript-eslint/no-explicit-any */
import { vi } from 'vitest';
import { apolloFetch } from './index';

// Minimal XMLHttpRequest stand-in: records the abort and fires the abort handler like a browser.
class FakeXHR {
    static last: FakeXHR | null = null;
    upload: Record<string, unknown> = {};
    withCredentials: boolean = false;
    aborted: boolean = false;
    onabort: (() => void) | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    constructor() { FakeXHR.last = this; }
    open(): void { /* no-op */ }
    setRequestHeader(): void { /* no-op */ }
    send(): void { /* the transfer stays in flight until aborted */ }
    abort(): void { this.aborted = true; this.onabort?.(); }
}

describe('upload cancel', () => {
    const realXHR = globalThis.XMLHttpRequest;
    beforeEach(() => { (globalThis as any).XMLHttpRequest = FakeXHR; });
    afterEach(() => { (globalThis as any).XMLHttpRequest = realXHR; });

    test('the upload registers a cancel handle that aborts the transfer', async () => {
        const registered: { cancel?: () => void } = {};
        const onCancel = vi.fn((handle: () => void) => { registered.cancel = handle; });

        const transfer = apolloFetch('/graphql', { method: 'POST', headers: {}, body: 'x', useUpload: true, onProgress: vi.fn(), onFailed: vi.fn(), onCancel });

        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(registered.cancel).toBeTypeOf('function');
        registered.cancel?.();
        expect(FakeXHR.last?.aborted).toBe(true);
        await expect(transfer).rejects.toMatchObject({ name: 'UploadTransferError', message: 'Upload aborted' });
    });
});
