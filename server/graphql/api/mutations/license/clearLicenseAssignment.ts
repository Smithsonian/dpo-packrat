import { gql } from 'graphql-tag';

const clearLicenseAssignment = gql`
    mutation clearLicenseAssignment($input: ClearLicenseAssignmentInput!) {
        clearLicenseAssignment(input: $input) {
            success
            message
        }
    }
`;

export default clearLicenseAssignment;
