import { gql } from 'graphql-tag';

const getVocabularyEntries = gql`
    query getVocabularyEntries($input: GetVocabularyEntriesInput!) {
        getVocabularyEntries(input: $input) {
            VocabularyEntries {
                eVocabSetID
                Vocabulary {
                    idVocabulary
                    Term
                    eVocabID
                }
            }
        }
    }
`;

export default getVocabularyEntries;
