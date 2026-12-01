import { gql } from 'graphql-tag';

const getProject = gql`
    query getProject($input: GetProjectInput!) {
        getProject(input: $input) {
            Project {
                idProject,
                SystemObject {
                    idSystemObject
                }
            }
        }
    }
`;

export default getProject;
