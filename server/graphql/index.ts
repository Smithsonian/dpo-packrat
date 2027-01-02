import { Request } from 'express';
import { ApolloServerOptions as ApolloServerOptionsType, BaseContext } from '@apollo/server';
import { GraphQLError, GraphQLFormattedError, Kind, OperationDefinitionNode, parse } from 'graphql';

import GraphQLApi from './api';
import schema from './schema';
import { isAuthenticated } from '../http/auth';
import * as COMMON from '@dpo-packrat/common';
import { RecordKeeper as RK } from '../records/recordKeeper';

// Query fields answered without a login (the client loads these before the user signs in).
const unauthenticatedGQLFields: Set<string> = new Set<string>([
    'getCurrentUser',
    'getVocabularyEntries',
    'getLicenseList',
]);

/** True when the request runs a query operation whose every top-level field is in the unauthenticated
 *  allowlist. The operation is resolved from the parsed document (honoring operationName), so a gated
 *  field or a second operation cannot ride along with an allowlisted one. Anything unparseable, any
 *  mutation or subscription, and any top-level fragment is refused. */
function isUnauthenticatedOperation(req: Request): boolean {
    const query: unknown = req.body?.query;
    if (typeof query !== 'string' || !query)
        return false;
    let operations: OperationDefinitionNode[];
    try {
        operations = parse(query).definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
    } catch {
        return false;
    }
    const operationName: unknown = req.body?.operationName;
    const operation: OperationDefinitionNode | undefined = (typeof operationName === 'string' && operationName)
        ? operations.find(op => op.name?.value === operationName)
        : (operations.length === 1 ? operations[0] : undefined);
    if (!operation || operation.operation !== 'query' || operation.selectionSet.selections.length === 0)
        return false;
    return operation.selectionSet.selections.every(sel => sel.kind === Kind.FIELD && unauthenticatedGQLFields.has(sel.name.value));
}

// Context value handed to resolvers.
export interface PackratContext extends BaseContext {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    user: any;
    isAuthenticated: boolean;
}

// Apollo 5: the context function is supplied to expressMiddleware at request time
// (it is no longer part of the ApolloServer constructor options). Throwing a
// GraphQLError with http.status here produces the 401 response for unauthenticated calls.
export const apolloContext = async ({ req }: { req: Request }): Promise<PackratContext> => {
    if (!isAuthenticated(req) && !isUnauthenticatedOperation(req)) {
        const gqlQuery: string = computeGQLQuery(req) || '';
        throw new GraphQLError(`${COMMON.authenticationFailureMessage} for ${gqlQuery}`, {
            extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } },
        });
    }

    return {
        user: req['user'],
        isAuthenticated: req['isAuthenticated'](),
    };
};

const ApolloServerOptions: ApolloServerOptionsType<PackratContext> = {
    schema,
    formatError: (formattedError: GraphQLFormattedError, error: unknown): GraphQLFormattedError => {
        // A refused request without a signed-in session is routine (an expired session, or every
        // session after a server restart); it is a warning, not a server failure.
        if (formattedError.extensions?.code === 'UNAUTHENTICATED') {
            RK.logWarning(RK.LogSection.eGQL,'request refused','not signed in',{ reason: formattedError.message },'GraphQL.Apollo.ServerOptions');
            return formattedError;
        }

        // Apollo 4+ no longer carries the thrown exception in extensions; the raw error is the
        // second argument. Pull the original error's stack for the log (carried in data).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const origError: any = (error as any)?.originalError || error;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const stack = origError?.stack || (error as any)?.stack || '(no stack)';
        // A failed GraphQL operation is an error per our log levels; log it once
        // (stack carried in data) rather than as two separate lines.
        RK.logError(RK.LogSection.eGQL,'Apollo server failed',`format error: ${formattedError.message}`,{ stack },'GraphQL.Apollo.ServerOptions');
        return formattedError;
    },
};

function computeGQLQuery(req: Request): string | null {
    // extract first line of query string
    // e.g. query = '{\n  getAssetVersionsDetails(input: {idAssetVersions: [101]}) {\n...'
    const query: string | undefined = req.body.query;
    if (!query)
        return null;
    let start: number = query.indexOf('{\n');
    if (start > -1)
        start += 2; // skip two spaces found after {\n
    const end: number = query.indexOf('{\n', start + 1);
    const queryTrim: string = (start > -1 && end > -1) ? query.substring(start + 1, end).trim() : '';
    return queryTrim;
}

export { GraphQLApi as default, schema, ApolloServerOptions, computeGQLQuery };
