import { gql } from 'graphql-tag';

const getItemsForSubject = gql`
    query getItemsForSubject($input: GetItemsForSubjectInput!) {
        getItemsForSubject(input: $input) {
            Item {
                idItem
                Name
            }
        }
    }
`;

export default getItemsForSubject;
