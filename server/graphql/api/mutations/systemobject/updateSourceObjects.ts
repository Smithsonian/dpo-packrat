import { gql } from 'graphql-tag';

const updateSourceObjects = gql`
    mutation updateSourceObjects($input: UpdateSourceObjectsInput!) {
        updateSourceObjects(input: $input) {
            success
            status
            message
        }
    }
`;

export default updateSourceObjects;
