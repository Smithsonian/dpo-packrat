import { gql } from 'graphql-tag';

const getAccessPolicy = gql`
    query getAccessPolicy($input: GetAccessPolicyInput!) {
        getAccessPolicy(input: $input) {
            AccessPolicy {
                idAccessPolicy
            }
        }
    }
`;

export default getAccessPolicy;
