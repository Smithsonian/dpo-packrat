import { gql } from 'graphql-tag';

const getUnitsFromNameSearch = gql`
    query getUnitsFromNameSearch($input: GetUnitsFromNameSearchInput!) {
        getUnitsFromNameSearch(input: $input) {
            Units {
                idUnit
                Name
                Abbreviation
                SystemObject {
                    idSystemObject
                }
            }
        }
    }
`;

export default getUnitsFromNameSearch;