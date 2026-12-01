import { gql } from 'graphql-tag';

const updateObjectDetails = gql`
    mutation updateObjectDetails($input: UpdateObjectDetailsInput!) {
        updateObjectDetails(input: $input) {
          success
          message
        }
    }
`;

export default updateObjectDetails;
