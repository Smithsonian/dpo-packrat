import { gql } from 'graphql-tag';

const getVersionsForAsset = gql`
    query getVersionsForAsset($input: GetVersionsForAssetInput!) {
        getVersionsForAsset(input: $input) {
          versions {
                idSystemObject
                idAssetVersion
                version
                name
                creator
                dateCreated
                size
                hash
                ingested
                Comment
                CommentLink
            }
        }
    }
`;

export default getVersionsForAsset;
