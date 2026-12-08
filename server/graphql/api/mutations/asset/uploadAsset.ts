import { gql } from 'graphql-tag';

const uploadAsset = gql`
    mutation uploadAsset($file: Upload!, $type: Int!, $idAsset: Int, $idSOAttachment: Int) {
        uploadAsset(file: $file, type: $type, idAsset: $idAsset, idSOAttachment: $idSOAttachment) {
            status
            idAssetVersions
            error
            warnings
        }
    }
`;

export default uploadAsset;
