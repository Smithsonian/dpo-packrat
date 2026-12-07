import { gql } from 'graphql-tag';

const createUnit = gql`
    mutation createUnit($input: CreateUnitInput!) {
        createUnit(input: $input) {
            Unit {
                idUnit
                SystemObject {
                    idSystemObject
                }
            }
        }
    }
`;

export default createUnit;
