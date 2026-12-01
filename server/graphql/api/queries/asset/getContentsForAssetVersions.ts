import { gql } from 'graphql-tag';

const getContentsForAssetVersions = gql`
    query getContentsForAssetVersions($input: GetContentsForAssetVersionsInput!) {
        getContentsForAssetVersions(input: $input) {
            AssetVersionContent {
                idAssetVersion
                folders
                all
            }
        }
    }
`;

export default getContentsForAssetVersions;
