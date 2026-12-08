import { gql } from 'graphql-tag';

const getIngestTitle = gql`
    query getIngestTitle($input: GetIngestTitleInput!) {
        getIngestTitle(input: $input) {
            ingestTitle {
                title
                forced
                subtitle
            }
            message
        }
    }
`;

export default getIngestTitle;
