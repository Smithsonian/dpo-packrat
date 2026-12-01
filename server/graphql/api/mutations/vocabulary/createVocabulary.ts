import { gql } from 'graphql-tag';

const createVocabulary = gql`
    mutation createVocabulary($input: CreateVocabularyInput!) {
        createVocabulary(input: $input) {
            Vocabulary {
                idVocabulary
            }
        }
    }
`;

export default createVocabulary;
