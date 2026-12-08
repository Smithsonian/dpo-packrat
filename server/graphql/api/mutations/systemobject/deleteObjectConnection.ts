import { gql } from 'graphql-tag';

const deleteObjectConnection = gql`
    mutation deleteObjectConnection($input: DeleteObjectConnectionInput!) {
        deleteObjectConnection(input: $input) {
            success
            details
        }
    }
`;

export default deleteObjectConnection;