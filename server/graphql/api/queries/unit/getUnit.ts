import { gql } from 'graphql-tag';

const getUnit = gql`
    query getUnit($input: GetUnitInput!) {
        getUnit(input: $input) {
            Unit {
                idUnit
            }
        }
    }
`;

export default getUnit;
