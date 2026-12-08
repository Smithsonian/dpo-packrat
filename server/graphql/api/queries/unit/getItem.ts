import { gql } from 'graphql-tag';

const getItem = gql`
    query getItem($input: GetItemInput!) {
        getItem(input: $input) {
            Item {
                idItem
            }
        }
    }
`;

export default getItem;
