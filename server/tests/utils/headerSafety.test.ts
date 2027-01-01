import { validateHeaderValue } from 'http';
import * as H from '../../utils/helpers';

describe('Content-Disposition for any filename', () => {
    test('a Unicode filename yields a header Node accepts, with an ASCII fallback and the exact UTF-8 name', () => {
        const header: string = H.Helpers.contentDisposition('attachment', 'Test – Curator’s Model.obj');
        expect(() => validateHeaderValue('Content-Disposition', header)).not.toThrow();
        expect(header).toBe('attachment; filename="Test - Curator\'s Model.obj"; filename*=UTF-8\'\'Test%20%E2%80%93%20Curator%E2%80%99s%20Model.obj');
    });

    test('characters with no ASCII equivalent, quotes, and control characters cannot break the header', () => {
        const header: string = H.Helpers.contentDisposition('inline', 'модель "v2"\r\nX-Injected: 1.glb');
        expect(() => validateHeaderValue('Content-Disposition', header)).not.toThrow();
        expect(header.startsWith('inline; filename="______ _v2___X-Injected: 1.glb"; filename*=UTF-8\'\'')).toBe(true);
        expect(header).not.toContain('\r');
        expect(header).not.toContain('\n');
    });

    test('a plain ASCII filename is unchanged in both forms', () => {
        expect(H.Helpers.contentDisposition('attachment', 'model_scan-01.zip')).toBe('attachment; filename="model_scan-01.zip"; filename*=UTF-8\'\'model_scan-01.zip');
    });
});

describe('request logging redaction', () => {
    test('credential headers are replaced and the original headers are left intact', () => {
        const headers = { host: 'packrat-test.si.edu', cookie: 'connect.sid=abc', authorization: 'Bearer xyz', referer: 'https://packrat-test.si.edu/' };
        const redacted = H.Helpers.redactHeaders(headers);
        expect(redacted).toEqual({ host: 'packrat-test.si.edu', cookie: '[redacted]', authorization: '[redacted]', referer: 'https://packrat-test.si.edu/' });
        expect(headers.cookie).toBe('connect.sid=abc');
    });

    test('password-like body fields are replaced', () => {
        expect(H.Helpers.redactBody({ email: 'user@si.edu', password: 'pw', previewToken: 't', idAsset: 4 }))
            .toEqual({ email: 'user@si.edu', password: '[redacted]', previewToken: '[redacted]', idAsset: 4 });
    });
});
