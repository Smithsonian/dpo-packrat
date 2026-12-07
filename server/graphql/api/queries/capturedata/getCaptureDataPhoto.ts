import { gql } from 'graphql-tag';

const getCaptureDataPhoto = gql`
    query getCaptureDataPhoto($input: GetCaptureDataPhotoInput!) {
        getCaptureDataPhoto(input: $input) {
            CaptureDataPhoto {
                idCaptureDataPhoto
            }
        }
    }
`;

export default getCaptureDataPhoto;
