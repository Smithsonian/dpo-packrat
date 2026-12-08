import { gql } from 'graphql-tag';

const getSubjectsForUnit = gql`
    query getSubjectsForUnit($input: GetSubjectsForUnitInput!) {
        getSubjectsForUnit(input: $input) {
            Subject {
                idSubject
                Name
            }
        }
    }
`;

export default getSubjectsForUnit;
