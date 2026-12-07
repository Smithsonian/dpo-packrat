import { gql } from 'graphql-tag';

const getCaptureData = gql`
    query getCaptureData($input: GetCaptureDataInput!) {
        getCaptureData(input: $input) {
            CaptureData {
                idCaptureData
            }
        }
    }
`;

export default getCaptureData;
