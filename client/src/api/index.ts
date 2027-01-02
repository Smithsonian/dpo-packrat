 
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * API (REST)
 *
 * This class is responsible for performing REST operations such
 * as login and logout.
 */
enum API_ROUTES {
    LOGIN = 'auth/login',
    LOGOUT = 'auth/logout',
    GEN_DOWNLOADS = 'api/scene/gen-downloads',
    GEN_SCENE = 'api/workflow/gen-scene',
    PROJECTS = 'api/project',
    REPORT = 'api/report',
    AUTH_USER_UNITS = 'api/auth/user',
    AUTH_UNIT = 'api/auth/unit',
    AUTH_PROJECT = 'api/auth/project',
    AUTH_USERS = 'api/auth/users',
    AUTH_UNITS = 'api/auth/units',
    AUTH_PROJECTS = 'api/auth/projects',
    AUTH_SUMMARY = 'api/auth/summary',
    AUTH_DENIALS = 'api/auth/denials',
}

export type AuthResponseType = {
    success: boolean;
    message?: string;
    originalUrl?: string;
};

export type RequestResponse = {
    success: boolean;
    message?: string;
    originalUrl?: string;
    data?: any;
    traceId?: string;
};

export default class API {
    static async login(email: string, password: string): Promise<AuthResponseType> {
        const body = JSON.stringify({ email, password });
        const options = {
            method: 'POST',
            body
        };

        return this.request(API_ROUTES.LOGIN, options);
    }
    static async logout(): Promise<AuthResponseType> {
        return this.request(API_ROUTES.LOGOUT);
    }

    // generation operations
    static async generateDownloads(idSystemObject: number[], statusOnly: boolean = false, rePublish: boolean = false): Promise<RequestResponse> {
        // initiates the generate downloads routine and either runs the recipe with the given id or returns its status.
        // idSystemObject = the SystemObject id for the Packrat Scene making this request
        const body = JSON.stringify({ statusOnly, rePublish, idSystemObject });
        let uri: string = API_ROUTES.GEN_DOWNLOADS;
        console.log('[PACKRAT:DEBUG] body: ',body);

        let options;
        if(statusOnly) {
            options = { method: 'GET' };
            uri += `?id=${idSystemObject[0]}`; // add our index. only get status for single element
        } else {
            options = { method: 'POST', body };
        }

        return this.request(uri, options);
    }
    static async generateScene(idSystemObject: number[], parameters?: any, statusOnly: boolean = false, includeExisting: boolean = false): Promise<RequestResponse> {
        // initiates the generate scene routine and either runs the recipe with the given id or returns its status.
        // idSystemObject = the SystemObject id for the Packrat Model/Scene making this request
        const params = { includeExisting, ...parameters };
        const body = JSON.stringify({ statusOnly, parameters: params, includeExisting, idSystemObject });
        let uri: string = API_ROUTES.GEN_SCENE;
        // console.log('[PACKRAT:DEBUG] API body: ',body);
        // console.log('[PACKRAT:DEBUG] API params: ',params);

        let options;
        if(statusOnly) {
            options = { method: 'GET' };
            uri += `?id=${idSystemObject[0]}`; // add our index. only get status for single element
        } else {
            options = { method: 'POST', body };
        }

        return this.request(uri, options);
    }

    // project operations
    static async getProjects(): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.PROJECTS}`, { method: 'GET' });
    }
    static async getProjectScenes(idProject: number): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.PROJECTS}/${idProject}/scenes`, { method: 'GET' });
    }

    // object details
    static async getObjectDetailsStatus(idSystemObject: number): Promise<RequestResponse> {
        let uri: string = 'api/object';
        if(idSystemObject && idSystemObject>0 && !isNaN(idSystemObject))
            uri += `/${idSystemObject}/status`;
        return this.request(uri, { method: 'GET' });
    }

    // object patch
    static async patchObject(idSystemObject: number, fields: Record<string, unknown>): Promise<RequestResponse> {
        const uri = `api/object/${idSystemObject}`;
        const body = JSON.stringify({ fields });
        return this.request(uri, { method: 'PATCH', body });
    }

    // object action — describe/retire/reinstate an object and its resolved dependents/assets.
    // scope 'cascade' (default) reaches all dependents; 'direct' touches only the object and its own assets.
    static async objectAction(idSystemObject: number, action: 'describe' | 'retire' | 'reinstate',
        scope: 'cascade' | 'direct' = 'cascade'): Promise<RequestResponse> {
        const body = JSON.stringify({ idSystemObject, action, scope });
        return this.request('api/object/action', { method: 'POST', body });
    }

    // bulk operation harness — list | describe | start (async gather) | status | results | apply (one item)
    static async bulkOperation(operation: string, mode: 'list' | 'describe' | 'start' | 'status' | 'results' | 'apply',
        args: { params?: Record<string, unknown>; idSystemObject?: number; idSystemObjects?: number[]; rowSettings?: Record<string, unknown> } = {}): Promise<RequestResponse> {
        const body = JSON.stringify({ operation, mode, ...args });
        return this.request('api/bulk/operation', { method: 'POST', body });
    }

    // scenes still in a published EDAN state (retired-first); orphan reconciliation report
    static async getPublishedScenes(): Promise<RequestResponse> {
        return this.request('api/scene/published', { method: 'GET' });
    }

    // preservation metrics for an inclusive date range; pass series=true for per-period plot data
    static async getMetrics(start: string, end: string, series: boolean = false, granularity: 'day' | 'week' | 'month' | 'year' = 'month', idProject?: number): Promise<RequestResponse> {
        const params = new URLSearchParams({ start, end });
        if (series) {
            params.set('series', '1');
            params.set('granularity', granularity);
        }
        if (idProject && idProject > 0)
            params.set('project', String(idProject));
        return this.request(`api/metrics?${params.toString()}`, { method: 'GET' });
    }

    // volumetric inspection results — returns the JSON produced by JobVolumeInspect
    // for the given asset version. data is null when no completed inspection exists.
    static async getVolumetricInspectionResults(idAssetVersion: number): Promise<RequestResponse> {
        return this.request(`api/asset-version/${idAssetVersion}/volume-inspection`, { method: 'GET' });
    }

    // zip central-directory listing for an asset version
    static async getZipContents(idAssetVersion: number): Promise<RequestResponse> {
        return this.request(`api/zip-contents/${idAssetVersion}`, { method: 'GET' });
    }

    // what ingesting an uploaded new version of a master model replaces, updates, adds and removes;
    // data is null when the upload is not a master model update and needs no confirmation
    static async getModelUpdatePreview(idAssetVersion: number): Promise<RequestResponse> {
        return this.request(`api/model/update-preview/${idAssetVersion}`, { method: 'GET' });
    }

    // resolves the idAssetVersion of the latest ZIP belonging to a CaptureData
    // SystemObject — null when none is attached. used by the CaptureData details
    // page to embed a ZipContentsView without the client touching the asset graph.
    static async getCaptureDataLatestZip(idSystemObject: number): Promise<RequestResponse> {
        return this.request(`api/capture-data/${idSystemObject}/latest-zip`, { method: 'GET' });
    }

    // direct URL for streaming a single entry from a ZIP — used as anchor href
    // for preview / download links rather than fetched here. When download=true,
    // the server returns Content-Disposition: attachment so the browser saves
    // the file instead of rendering it inline.
    static zipEntryUrl(idAssetVersion: number, entryPath: string, download: boolean = false): string {
        const base = `${API.serverEndpoint()}/api/zip-entry/${idAssetVersion}?path=${encodeURIComponent(entryPath)}`;
        return download ? `${base}&download=1` : base;
    }

    // validation reports
    static async getReport(type: 'asset-files', date: Date, format: 'csv' | 'json', inline: boolean = false): Promise<RequestResponse> {

        const reportDate: string = date.toISOString().split('T')[0];

        const uri: string = `${API_ROUTES.REPORT}/${type}/${reportDate}/${format}`;
        if(inline===true)
            return this.request(uri+'?inline', { method: 'GET' });

        window.location.href = `${API.serverEndpoint()}/${uri}`;
        return {
            success: true,
            message: 'Download triggered',
            originalUrl: uri
        };
    }
    static async getReportList(type: 'asset-files'): Promise<RequestResponse> {
        const uri: string = `${API_ROUTES.REPORT}/${type}`;
        return this.request(uri, { method: 'GET' });
    }
    static async createReport(type: 'asset-files'): Promise<RequestResponse> {
        const uri: string = `${API_ROUTES.REPORT}/${type}`;
        return this.request(uri, { method: 'POST' });
    }

    // contacts
    static async getContacts(id?: number): Promise<RequestResponse> {
        let uri: string = 'api/contact';
        if(id && id>0 && !isNaN(id))
            uri += `/${id}`;
        return this.request(uri, { method: 'GET' });
    }

    // units
    static async getUnits(id?: number): Promise<RequestResponse> {
        let uri: string = 'api/unit';
        if(id && id>0 && !isNaN(id))
            uri += `/${id}`;
        return this.request(uri, { method: 'GET' });
    }

    // external sources
    static async getExternalSources(): Promise<RequestResponse> {
        return this.request('api/external-source', { method: 'GET' });
    }
    static async createExternalSource(data: { Name: string; ReferrerPattern?: string | null }): Promise<RequestResponse> {
        const body = JSON.stringify(data);
        return this.request('api/external-source', { method: 'POST', body });
    }
    static async updateExternalSource(id: number, data: { Name?: string; ReferrerPattern?: string | null; isActive?: boolean }): Promise<RequestResponse> {
        const body = JSON.stringify(data);
        return this.request(`api/external-source/${id}`, { method: 'PUT', body });
    }

    // webdav token
    static async getWebDAVToken(idSystemObject: number): Promise<RequestResponse> {
        return this.request(`api/scene/${idSystemObject}/webdav-token`, { method: 'POST' });
    }

    // authorization management
    static async getUserUnits(idUser: number): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.AUTH_USER_UNITS}/${idUser}/units`, { method: 'GET' });
    }
    static async setUserUnits(idUser: number, unitIds: number[]): Promise<RequestResponse> {
        const body = JSON.stringify({ unitIds });
        return this.request(`${API_ROUTES.AUTH_USER_UNITS}/${idUser}/units`, { method: 'PUT', body });
    }
    static async getUnitAuth(idUnit: number): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.AUTH_UNIT}/${idUnit}`, { method: 'GET' });
    }
    static async setUnitAuth(idUnit: number, authorizedUserIds: number[]): Promise<RequestResponse> {
        const body = JSON.stringify({ authorizedUserIds });
        return this.request(`${API_ROUTES.AUTH_UNIT}/${idUnit}`, { method: 'PUT', body });
    }
    static async getProjectAuth(idProject: number): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.AUTH_PROJECT}/${idProject}`, { method: 'GET' });
    }
    static async setProjectAuth(idProject: number, isRestricted: boolean, authorizedUserIds: number[]): Promise<RequestResponse> {
        const body = JSON.stringify({ isRestricted, authorizedUserIds });
        return this.request(`${API_ROUTES.AUTH_PROJECT}/${idProject}`, { method: 'PUT', body });
    }
    static async getAuthUsers(): Promise<RequestResponse> {
        return this.request(API_ROUTES.AUTH_USERS, { method: 'GET' });
    }
    static async getAuthUnits(): Promise<RequestResponse> {
        return this.request(API_ROUTES.AUTH_UNITS, { method: 'GET' });
    }
    static async getAuthProjects(): Promise<RequestResponse> {
        return this.request(API_ROUTES.AUTH_PROJECTS, { method: 'GET' });
    }
    static async getAuthSummary(): Promise<RequestResponse> {
        return this.request(API_ROUTES.AUTH_SUMMARY, { method: 'GET' });
    }
    static async getAuthDenials(startDate: string, endDate: string): Promise<RequestResponse> {
        return this.request(`${API_ROUTES.AUTH_DENIALS}?startDate=${startDate}&endDate=${endDate}`, { method: 'GET' });
    }

    // service status
     
    static async getServiceStatus(): Promise<any> {
        return this.request('api/status', { method: 'GET' });
    }

    // system operations
    static async solrReindex(): Promise<RequestResponse> {
        return this.request('solr/index', { method: 'POST' });
    }
     
    static async solrReindexStatus(): Promise<any> {
        return this.request('solr/index/status', { method: 'GET' });
    }
    static async solrRebuildIndex(): Promise<RequestResponse> {
        return this.request('solr/rebuild', { method: 'POST' });
    }

    // EDAN resource-folder retention cleanup: preview (read-only) vs execute (removes eligible entries)
    static async edanCleanupPreview(days: number): Promise<RequestResponse> {
        return this.request(`api/system/edan-cleanup?days=${days}`, { method: 'GET' });
    }
    static async edanCleanupExecute(days: number): Promise<RequestResponse> {
        return this.request(`api/system/edan-cleanup?days=${days}`, { method: 'POST' });
    }

    // read-only EDAN query probe: op=search (queryCollection) or op=content (fetchContent by id/url)
    static async edanQuery(params: Record<string, string>): Promise<RequestResponse> {
        const qs: string = new URLSearchParams(params).toString();
        return this.request(`api/system/edan-query?${qs}`, { method: 'GET' });
    }

    // general routines
    static async request(route: string, options: RequestInit = {}): Promise<any> {
        const serverEndpoint = API.serverEndpoint();

        // Per-request trace id: sent as a header so it appears on every server log line for
        // this request, and attached to the response so error toasts can reference it.
        const traceId: string = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') ? crypto.randomUUID() : '';
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(options.headers as Record<string, string> ?? {})
        };
        if (traceId)
            headers['X-Trace-Id'] = traceId;
        const defaultOptions: RequestInit = {
            ...options,
            headers,
            credentials: 'include'
        };

        // TODO: return an error response
        return fetch(`${serverEndpoint}/${route}`, defaultOptions)
            .then(async response => {
                // Check if the response returned a successful status code
                if (!response.ok) {
                    console.log('[Packrat: Error] response: ',response);
                    return { success: false, message: response.statusText, traceId };
                }
                const data = await response.json(); // Assuming the server responds with JSON
                if (data && typeof data === 'object' && traceId && data.traceId === undefined)
                    data.traceId = traceId;
                return data;
            })
            .catch(error => {
                console.error(`[Packrat] could not complete request (${route}) due to error: ${error}`);
            });
    }
    static serverEndpoint(): string {
        // If we're accessing Packrat via Telework, hard-code server path to the server directory of the host root
        switch (window.location.hostname.toLowerCase()) {
            case 'packrat-telework.si.edu':         return 'https://packrat-telework.si.edu/server';        // production
            case 'packrat-test-telework.si.edu':    return 'https://packrat-test-telework.si.edu/server';   // staging
        }

        const { REACT_APP_PACKRAT_SERVER_ENDPOINT } = import.meta.env;
        if (!REACT_APP_PACKRAT_SERVER_ENDPOINT)
            throw new Error('REACT_APP_PACKRAT_SERVER_ENDPOINT is not defined!');

        return REACT_APP_PACKRAT_SERVER_ENDPOINT;
    }
}
