import { gql } from 'graphql-tag';

const createVocabularySet = gql`
    mutation createVocabularySet($input: CreateVocabularySetInput!) {
        createVocabularySet(input: $input) {
            VocabularySet {
                idVocabularySet
            }
        }
    }
`;

export default createVocabularySet;
