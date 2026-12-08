import { gql } from 'graphql-tag';

const assignLicense = gql`
    mutation assignLicense($input: AssignLicenseInput!) {
        assignLicense(input: $input) {
            success
            message
        }
    }
`;

export default assignLicense;
