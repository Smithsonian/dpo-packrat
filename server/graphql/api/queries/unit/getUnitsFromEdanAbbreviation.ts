import { gql } from 'graphql-tag';

const getUnitsFromEdanAbbreviation = gql`
    query getUnitsFromEdanAbbreviation($input: GetUnitsFromEdanAbbreviationInput!) {
        getUnitsFromEdanAbbreviation(input: $input) {
            Units {
                idUnit
                Name
            }
        }
    }
`;

export default getUnitsFromEdanAbbreviation;