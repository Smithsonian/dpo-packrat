import { gql } from 'graphql-tag';

const getVoyagerParams = gql`
    query getVoyagerParams($input: GetVoyagerParamsInput!) {
        getVoyagerParams(input: $input) {
            path
            document
            idSystemObjectScene
        }
    }
`;

export default getVoyagerParams;
