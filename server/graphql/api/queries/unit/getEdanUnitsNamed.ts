import { gql } from 'graphql-tag';

const getEdanUnitsNamed = gql`
    query getEdanUnitsNamed {
        getEdanUnitsNamed {
            UnitEdan {
                idUnitEdan
                Name
                Abbreviation
                idUnit
            }
        }
    }
`;

export default getEdanUnitsNamed;
