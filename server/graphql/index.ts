import { Request } from 'express';
import { ApolloServerOptions as ApolloServerOptionsType, BaseContext } from '@apollo/server';
import { GraphQLError, GraphQLFormattedError } from 'graphql';

import GraphQLApi from './api';
import schema from './schema';
import { isAuthenticated } from '../http/auth';
import * as COMMON from '@dpo-packrat/common';
import * as H from '../utils/helpers';
import { RecordKeeper as RK } from '../records/recordKeeper';

const unauthenticatedGQLQueries: Set<string> = new Set<string>([
    'getCurrentUser',
    'getVocabularyEntries(input: $input)',
    'getLicenseList(input: $input)',
    'getAllUsers(input: $input)',
]);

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
    if (!isAuthenticated(req)) {
        const gqlQuery: string = computeGQLQuery(req) || '';
        if (!unauthenticatedGQLQueries.has(gqlQuery))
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
        // Apollo 4+ no longer carries the thrown exception in extensions; the raw error is the
        // second argument. Pull the original error's stack for the log (carried in data).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const origError: any = (error as any)?.originalError || error;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const stack = origError?.stack || (error as any)?.stack || '(no stack)';
        // A failed GraphQL operation is an error per our log levels; log it once
        // (stack carried in data) rather than as two separate lines.
        RK.logError(RK.LogSection.eGQL,'Apollo server failed',`format error: ${H.Helpers.getErrorString(formattedError)}`,{ stack },'GraphQL.Apollo.ServerOptions');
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
