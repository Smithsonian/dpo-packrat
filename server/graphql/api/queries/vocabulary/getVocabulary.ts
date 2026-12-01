import { gql } from 'graphql-tag';

const getVocabulary = gql`
    query getVocabulary($input: GetVocabularyInput!) {
        getVocabulary(input: $input) {
            Vocabulary {
                idVocabulary
            }
        }
    }
`;

export default getVocabulary;
