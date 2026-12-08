import { gql } from 'graphql-tag';

const publish = gql`
    mutation publish($input: PublishInput!) {
        publish(input: $input) {
            success
            eState
            message
        }
    }
`;

export default publish;
