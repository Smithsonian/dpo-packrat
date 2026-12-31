import * as querystring from 'querystring';

/** A Solr range filter clause; a missing start or end is open-ended (`*`). */
export interface SolrRangeFilter {
    field: string;
    start?: string | number | null;
    end?: string | number | null;
}

/**
 * Builds the query string for a Solr `select` request. Each method appends one Solr parameter, in call
 * order, already URL-encoded; `build()` joins them. Only the parameters Packrat uses are provided.
 */
export class SolrQuery {
    private parameters: string[] = [];

    /** Selects the query parser (`defType`), e.g. 'edismax'. */
    defType(type: string): SolrQuery {
        this.parameters.push(`defType=${type}`);
        return this;
    }

    /** Uses the Extended DisMax query parser. */
    edismax(): SolrQuery {
        return this.defType('edismax');
    }

    /** Main query (`q`). */
    q(query: string): SolrQuery {
        this.parameters.push(`q=${encodeURIComponent(query)}`);
        return this;
    }

    /** Query fields with boosts (`qf`), e.g. { CommonIdentifier: 5, _text_: 1 } → `CommonIdentifier^5 _text_^1`. */
    qf(fields: Record<string, number>): SolrQuery {
        this.parameters.push(`qf=${querystring.stringify(fields, '%20', '^')}`);
        return this;
    }

    /** Filter query (`fq`) of the form `field:value`; the value is used verbatim (callers quote/escape). */
    matchFilter(field: string, value: string | number): SolrQuery {
        this.parameters.push(`fq=${encodeURIComponent(`${field}:${value}`)}`);
        return this;
    }

    /** Filter query (`fq`) of one or more AND-ed range clauses: `(field:[start TO end] AND ...)`. */
    rangeFilter(ranges: SolrRangeFilter[]): SolrQuery {
        const clauses: string[] = ranges.map(range =>
            `${range.field}:[${range.start ? range.start.toString() : '*'}%20TO%20${range.end ? range.end.toString() : '*'}]`);
        this.parameters.push(`fq=(${clauses.join('%20AND%20')})`);
        return this;
    }

    /** Sort order (`sort`), e.g. { CommonOTNumber: 'asc', id: 'asc' } → `CommonOTNumber asc,id asc`. */
    sort(order: Record<string, 'asc' | 'desc'>): SolrQuery {
        this.parameters.push(`sort=${querystring.stringify(order, ',', '%20')}`);
        return this;
    }

    /** Offset of the first row (`start`). Cannot be combined with cursorMark. */
    start(start: number): SolrQuery {
        this.parameters.push(`start=${start}`);
        return this;
    }

    /** Cursor pagination mark (`cursorMark`); '*' starts a new cursor. Cannot be combined with start. */
    cursorMark(mark: string = '*'): SolrQuery {
        this.parameters.push(`cursorMark=${encodeURIComponent(mark)}`);
        return this;
    }

    /** Field list to return (`fl`). */
    fl(fields: string | string[]): SolrQuery {
        this.parameters.push(`fl=${encodeURIComponent(Array.isArray(fields) ? fields.join(',') : fields)}`);
        return this;
    }

    /** Maximum number of rows to return (`rows`). */
    rows(rows: number): SolrQuery {
        this.parameters.push(`rows=${rows}`);
        return this;
    }

    /** The encoded query string (without the response-format parameter). */
    build(): string {
        return this.parameters.join('&');
    }
}
