import { gql } from 'graphql-tag';

const getSubjectList = gql`
    query getSubjectList($input: GetSubjectListInput!) {
        getSubjectList(input: $input) {
            subjects {
                idSubject
                idSystemObject
                UnitAbbreviation
                SubjectName
                IdentifierPublic
            }
        }
    }
`;

export default getSubjectList;