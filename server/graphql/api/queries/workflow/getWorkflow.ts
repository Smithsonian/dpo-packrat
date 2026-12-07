import { gql } from 'graphql-tag';

const getWorkflow = gql`
    query getWorkflow($input: GetWorkflowInput!) {
        getWorkflow(input: $input) {
            Workflow {
                idWorkflow
            }
        }
    }
`;

export default getWorkflow;
