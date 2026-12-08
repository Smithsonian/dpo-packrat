import { gql } from 'graphql-tag';

const ingestData = gql`
    mutation ingestData($input: IngestDataInput!) {
        ingestData(input: $input) {
            success
            message
        }
    }
`;

export default ingestData;
