/* eslint-disable @typescript-eslint/no-explicit-any */
import * as H from '../../../utils/helpers';
import { RecordKeeper as RK } from '../../../records/recordKeeper';
import { SolrQuery } from './SolrQuery';

export enum eSolrCore {
    ePackrat,
    ePackratMeta,
}

/** The parts of a Solr `select` response Packrat reads. */
export interface SolrSearchResponse {
    response: { numFound: number; start: number; docs: any[] };
    nextCursorMark?: string;
}

/**
 * Minimal Solr HTTP client for one core: JSON document updates (add, commit, delete-all) and `select`
 * queries built with SolrQuery. Requests go over Node's built-in fetch; any non-2xx response is an error.
 */
export class SolrClient {
    private _host: string;
    private _port: number;
    private _core: string;

    private static defaultSolrHost: string | undefined = undefined;
    private static defaultSolrPort: number = 8983;

    private static initDefaults(): void {
        const { PACKRAT_SOLR_HOST } = process.env;
        SolrClient.defaultSolrHost = PACKRAT_SOLR_HOST ?? 'packrat-solr';
    }

    constructor(host: string | null, port: number | null, eCore: eSolrCore | null) {
        if (!SolrClient.defaultSolrHost)
            SolrClient.initDefaults();

        if (!host)
            host = SolrClient.defaultSolrHost!;
        if (!port)
            port = SolrClient.defaultSolrPort;

        let core: string | null = null;
        switch (eCore) {
            default:
            case eSolrCore.ePackrat: core = 'packrat'; break;
            case eSolrCore.ePackratMeta: core = 'packratMeta'; break;
        }

        this._host = host;
        this._port = port;
        this._core = core;
    }

    solrUrl(): string {
        return `http://${this._host}:${this._port}/solr/${this._core}`;
    }

    core(): string {
        return this._core;
    }

    /** Starts a new select query for this core. */
    query(): SolrQuery {
        return new SolrQuery();
    }

    /** Runs a select query; throws on transport errors and non-2xx responses. */
    async search(query: SolrQuery): Promise<SolrSearchResponse> {
        const params: string = query.build();
        return await this.request(`/select?${params ? params + '&' : ''}wt=json`, 'GET') as SolrSearchResponse;
    }

    async add(docs: any[]): Promise<H.IOResults> {
        try {
            await this.update(docs);
            return { success: true };
        } catch (err) /* istanbul ignore next */ {
            const error: string = `SolrClient.add failed: ${H.Helpers.getErrorString(err)}`;
            RK.logError(RK.LogSection.eNAV,'add failed',H.Helpers.getErrorString(err),{ solrCore: this._core, count: docs.length },'Navigation.Solr.Client');
            return { success: false, error };
        }
    }

    async commit(): Promise<H.IOResults> {
        try {
            await this.update({ commit: {} });
            return { success: true };
        } catch (err) /* istanbul ignore next */ {
            const error: string = `SolrClient.commit failed: ${H.Helpers.getErrorString(err)}`;
            RK.logError(RK.LogSection.eNAV,'commit failed',H.Helpers.getErrorString(err),{ solrCore: this._core },'Navigation.Solr.Client');
            return { success: false, error };
        }
    }

    async deleteAll(): Promise<H.IOResults> {
        try {
            await this.update({ delete: { query: '*:*' } });
            return { success: true };
        } catch (err) /* istanbul ignore next */ {
            const error: string = `SolrClient.deleteAll failed: ${H.Helpers.getErrorString(err)}`;
            RK.logError(RK.LogSection.eNAV,'deleteAll failed',H.Helpers.getErrorString(err),{ solrCore: this._core },'Navigation.Solr.Client');
            return { success: false, error };
        }
    }

    /** Posts a JSON update command (documents array, commit, or delete) to the core's JSON update handler. */
    private async update(body: any): Promise<any> {
        return await this.request('/update/json?wt=json', 'POST', JSON.stringify(body));
    }

    private async request(pathAndQuery: string, method: 'GET' | 'POST', body?: string): Promise<any> {
        const headers: Record<string, string> = { accept: 'application/json; charset=utf-8' };
        if (body !== undefined)
            headers['content-type'] = 'application/json';

        const response: Response = await fetch(`${this.solrUrl()}${pathAndQuery}`, { method, headers, body });
        const text: string = await response.text();
        if (!response.ok)
            throw new Error(`Request HTTP error ${response.status}: ${text}`);
        return JSON.parse(text);
    }
}
