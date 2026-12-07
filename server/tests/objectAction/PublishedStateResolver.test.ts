import * as COMMON from '@dpo-packrat/common';
import { effectivePublishedState } from '../../objectAction/PublishedStateResolver';
import { PublishedStateVersion } from '../../utils/publishedState';

const { ePublished, eAPIOnly, eInternal, eNotPublished } = COMMON.ePublishedState;

function version(id: number, published: COMMON.ePublishedState): PublishedStateVersion {
    return { idSystemObjectVersion: id, published, dateCreated: new Date(2026, 0, id) };
}

describe('effectivePublishedState', () => {
    describe('audit event present (authoritative)', () => {
        test('published event wins over a re-versioned (reset) latest version', () => {
            expect(effectivePublishedState(ePublished, [version(1, ePublished), version(2, eNotPublished)])).toBe(ePublished);
        });

        test('unpublish event wins over an older published version', () => {
            expect(effectivePublishedState(eNotPublished, [version(1, ePublished), version(2, eNotPublished)])).toBe(eNotPublished);
        });

        test('non-public published states are preserved', () => {
            expect(effectivePublishedState(eAPIOnly, [])).toBe(eAPIOnly);
            expect(effectivePublishedState(eInternal, [])).toBe(eInternal);
        });
    });

    describe('no audit event (legacy fallback)', () => {
        test('published then re-versioned is still treated as published', () => {
            expect(effectivePublishedState(null, [version(1, ePublished), version(2, eNotPublished), version(3, eNotPublished)])).toBe(ePublished);
        });

        test('uses the most recent published version state, regardless of input order', () => {
            expect(effectivePublishedState(null, [version(3, eNotPublished), version(1, ePublished), version(2, eAPIOnly)])).toBe(eAPIOnly);
        });

        test('latest version published is treated as published', () => {
            expect(effectivePublishedState(null, [version(1, eNotPublished), version(2, ePublished)])).toBe(ePublished);
        });

        test('never published is not published', () => {
            expect(effectivePublishedState(null, [version(1, eNotPublished), version(2, eNotPublished)])).toBe(eNotPublished);
        });

        test('no versions is not published', () => {
            expect(effectivePublishedState(null, [])).toBe(eNotPublished);
        });
    });
});
