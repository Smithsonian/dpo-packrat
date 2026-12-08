import { gql } from 'graphql-tag';

const deleteIdentifier = gql`
    mutation deleteIdentifier($input: DeleteIdentifierInput!) {
        deleteIdentifier(input: $input) {
            success
            message
        }
    }
`;

export default deleteIdentifier;