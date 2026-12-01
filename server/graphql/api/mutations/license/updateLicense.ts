import { gql } from 'graphql-tag';

const updateLicense = gql`
    mutation updateLicense($input: UpdateLicenseInput!) {
        updateLicense(input: $input) {
            License {
                idLicense
                Name
                Description
                RestrictLevel
            }
        }
    }
`;

export default updateLicense;