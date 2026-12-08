import { gql } from 'graphql-tag';

const createGeoLocation = gql`
    mutation createGeoLocation($input: CreateGeoLocationInput!) {
        createGeoLocation(input: $input) {
            GeoLocation {
                idGeoLocation
            }
        }
    }
`;

export default createGeoLocation;
