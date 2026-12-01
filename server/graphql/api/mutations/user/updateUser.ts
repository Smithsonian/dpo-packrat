import { gql } from 'graphql-tag';

const createUser = gql`
    mutation updateUser($input: UpdateUserInput!) {
        updateUser(input: $input) {
            User {
                idUser
                EmailAddress
                Name
                Active
                DateActivated
                DateDisabled
                EmailSettings
                WorkflowNotificationTime
                SlackID
            }
        }
    }
`;

export default createUser;