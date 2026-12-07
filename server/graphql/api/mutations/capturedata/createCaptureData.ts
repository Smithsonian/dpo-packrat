import { gql } from 'graphql-tag';

const createCaptureData = gql`
    mutation createCaptureData($input: CreateCaptureDataInput!) {
        createCaptureData(input: $input) {
            CaptureData {
                idCaptureData
            }
        }
    }
`;

export default createCaptureData;
