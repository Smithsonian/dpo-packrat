import { gql } from 'graphql-tag';

const getAsset = gql`
    query getAsset($input: GetAssetInput!) {
        getAsset(input: $input) {
            Asset {
                idAsset
                idVAssetType
            }
        }
    }
`;

export default getAsset;
