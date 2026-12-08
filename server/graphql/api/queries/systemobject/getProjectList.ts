import { gql } from 'graphql-tag';

const getProjectList = gql`
    query getProjectList($input: GetProjectListInput!) {
        getProjectList(input: $input) {
            projects {
                idProject
                Name
                SystemObject {
                    idSystemObject
                }
            }
        }
    }
`;

export default getProjectList;