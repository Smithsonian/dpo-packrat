import { gql } from 'graphql-tag';

const createSubject = gql`
    mutation createSubject($input: CreateSubjectInput!) {
        createSubject(input: $input) {
            Subject {
                idSubject
            }
        }
    }
`;

export default createSubject;
