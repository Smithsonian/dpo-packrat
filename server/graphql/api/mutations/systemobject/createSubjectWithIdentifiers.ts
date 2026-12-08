import { gql } from 'graphql-tag';

const createSubjectWithIdentifiers = gql`
    mutation createSubjectWithIdentifiers($input: CreateSubjectWithIdentifiersInput!) {
        createSubjectWithIdentifiers(input: $input) {
            success
            message
        }
    }
`;

export default createSubjectWithIdentifiers;