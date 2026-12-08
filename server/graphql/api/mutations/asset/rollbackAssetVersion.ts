import { gql } from 'graphql-tag';

const rollbackAssetVersion = gql`
    mutation rollbackAssetVersion($input: RollbackAssetVersionInput!) {
        rollbackAssetVersion(input: $input) {
            success
            message
        }
    }
`;

export default rollbackAssetVersion;