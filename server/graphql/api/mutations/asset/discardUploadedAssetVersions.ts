import { gql } from 'graphql-tag';

const discardUploadedAssetVersions = gql`
    mutation discardUploadedAssetVersions($input: DiscardUploadedAssetVersionsInput!) {
        discardUploadedAssetVersions(input: $input) {
            success
            message
        }
    }
`;

export default discardUploadedAssetVersions;
