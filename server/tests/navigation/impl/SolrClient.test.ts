import { SolrClient, eSolrCore } from '../../../navigation/impl/NavigationSolr/SolrClient';
import { expectLogErrors } from '../../logGate';

// Hermetic coverage for the Solr HTTP contract: the exact endpoint, method, headers and body each
// operation sends, and how responses (including errors) come back. fetch is mocked; no live Solr.
describe('SolrClient: HTTP contract', () => {
    let fetchSpy: jest.SpyInstance;
    const client = (): SolrClient => new SolrClient('solr-host', 8983, eSolrCore.ePackrat);
    // a Response body can be read once, so each mocked call gets a fresh Response
    const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

    beforeEach(() => {
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => ok({ responseHeader: { status: 0 } }));
    });
    afterEach(() => jest.restoreAllMocks());

    const call = (): { url: string, init: RequestInit } => {
        const [url, init] = fetchSpy.mock.calls[0];
        return { url: String(url), init: init as RequestInit };
    };

    test('targets the configured core', () => {
        expect(client().solrUrl()).toBe('http://solr-host:8983/solr/packrat');
        expect(new SolrClient('solr-host', 8983, eSolrCore.ePackratMeta).solrUrl()).toBe('http://solr-host:8983/solr/packratMeta');
    });

    test('search GETs /select with the built query plus wt=json and returns the parsed response', async () => {
        fetchSpy.mockImplementation(async () => ok({ response: { numFound: 1, start: 0, docs: [{ id: 7 }] }, nextCursorMark: 'AoE' }));
        const solr = client();
        const result = await solr.search(solr.query().q('*:*').rows(10));

        const { url, init } = call();
        expect(url).toBe('http://solr-host:8983/solr/packrat/select?q=*%3A*&rows=10&wt=json');
        expect(init.method).toBe('GET');
        expect(init.body).toBeUndefined();
        expect(result.response.docs).toEqual([{ id: 7 }]);
        expect(result.nextCursorMark).toBe('AoE');
    });

    test('add POSTs the documents as JSON to the JSON update handler', async () => {
        const docs = [{ id: 1, CommonName: 'Unit A', ChildrenDateCreated: new Date('2026-05-01T00:00:00Z') }];
        expect(await client().add(docs)).toEqual({ success: true });

        const { url, init } = call();
        expect(url).toBe('http://solr-host:8983/solr/packrat/update/json?wt=json');
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
        expect(JSON.parse(init.body as string)).toEqual([{ id: 1, CommonName: 'Unit A', ChildrenDateCreated: '2026-05-01T00:00:00.000Z' }]);
    });

    test('commit and deleteAll POST the matching update commands', async () => {
        expect(await client().commit()).toEqual({ success: true });
        expect(JSON.parse(call().init.body as string)).toEqual({ commit: {} });

        fetchSpy.mockClear();
        expect(await client().deleteAll()).toEqual({ success: true });
        expect(JSON.parse(call().init.body as string)).toEqual({ delete: { query: '*:*' } });
    });

    test('a non-2xx response is an error carrying the status and Solr message', async () => {
        fetchSpy.mockImplementation(async () => new Response('{"error":{"msg":"undefined field Foo"}}', { status: 400 }));
        const solr = client();
        await expect(solr.search(solr.query().q('Foo:1'))).rejects.toThrow('Request HTTP error 400: {"error":{"msg":"undefined field Foo"}}');

        expectLogErrors('Navigation.Solr.Client');
        const res = await solr.add([{ id: 1 }]);
        expect(res.success).toBe(false);
        expect(res.error).toContain('Request HTTP error 400');
    });

    test('a transport failure is reported, not thrown, by update operations', async () => {
        expectLogErrors('Navigation.Solr.Client');
        fetchSpy.mockRejectedValue(new TypeError('fetch failed'));
        const res = await client().commit();
        expect(res).toEqual({ success: false, error: 'SolrClient.commit failed: fetch failed' });
    });
});
