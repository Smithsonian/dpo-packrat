import { gql } from 'graphql-tag';

const createCaptureDataPhoto = gql`
    mutation createCaptureDataPhoto($input: CreateCaptureDataPhotoInput!) {
        createCaptureDataPhoto(input: $input) {
            CaptureDataPhoto {
                idCaptureDataPhoto
            }
        }
    }
`;

export default createCaptureDataPhoto;
