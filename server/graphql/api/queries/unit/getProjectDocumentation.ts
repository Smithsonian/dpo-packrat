import { gql } from 'graphql-tag';

const getProjectDocumentation = gql`
    query getProjectDocumentation($input: GetProjectDocumentationInput!) {
        getProjectDocumentation(input: $input) {
            ProjectDocumentation {
                idProjectDocumentation
            }
        }
    }
`;

export default getProjectDocumentation;
