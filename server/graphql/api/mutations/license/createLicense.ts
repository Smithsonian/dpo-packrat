import { gql } from 'graphql-tag';

const createLicense = gql`
    mutation createLicense($input: CreateLicenseInput!) {
        createLicense(input: $input) {
            License {
                idLicense
                Name
                Description
                RestrictLevel
            }
        }
    }
`;

export default createLicense;