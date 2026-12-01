import { gql } from 'graphql-tag';

const getObjectChildren = gql`
    query getObjectChildren($input: GetObjectChildrenInput!) {
        getObjectChildren(input: $input) {
            success
            error
            entries {
                idSystemObject
                name
                objectType
                idObject
                metadata
                retired
            }
            metadataColumns
            cursorMark
            total
        }
    }
`;

export default getObjectChildren;
