import { gql } from 'graphql-tag';

const getIntermediaryFile = gql`
    query getIntermediaryFile($input: GetIntermediaryFileInput!) {
        getIntermediaryFile(input: $input) {
            IntermediaryFile {
                idIntermediaryFile
            }
        }
    }
`;

export default getIntermediaryFile;
