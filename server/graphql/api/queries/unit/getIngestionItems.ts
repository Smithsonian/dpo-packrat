import { gql } from 'graphql-tag';

const getIngestionItems = gql`
    query getIngestionItems($input: GetIngestionItemsInput!) {
        getIngestionItems(input: $input) {
            IngestionItem {
                idItem
                EntireSubject
                MediaGroupName
                idProject
                ProjectName
            }
            message
        }
    }
`;

export default getIngestionItems;
