import { gql } from 'graphql-tag';

const updateDerivedObjects = gql`
    mutation updateDerivedObjects($input: UpdateDerivedObjectsInput!) {
        updateDerivedObjects(input: $input) {
            success
            message
            status
        }
    }
`;

export default updateDerivedObjects;
