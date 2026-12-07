import { gql } from 'graphql-tag';

const rollbackSystemObjectVersion = gql`
    mutation rollbackSystemObjectVersion($input: RollbackSystemObjectVersionInput!) {
        rollbackSystemObjectVersion(input: $input) {
            success
            message
        }
    }
`;

export default rollbackSystemObjectVersion;