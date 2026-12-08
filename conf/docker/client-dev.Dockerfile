FROM node:24-alpine AS client
# Add a work directory, copy package.json for caching, copy app files
WORKDIR /app
ADD package*.json yarn.lock ./
COPY . .

# Remove server to prevent duplication
RUN rm -rf server

# Install bash
RUN apk update
RUN apk add bash

# Install dependencies and build
RUN mkdir -p /app/node_modules/@dpo-packrat/ && ln -s /app/common /app/node_modules/@dpo-packrat/common
RUN yarn install --frozen-lockfile --network-timeout 600000 || (yarn cache clean && yarn install --frozen-lockfile --network-timeout 600000)
RUN yarn build:dev

# Serve the Vite build as a static SPA (produced by `yarn build:dev` above) rather than
# running the dev server — so staging has no HMR websocket or unbundled CJS-module
# resolution behind the reverse proxy, and exercises the same artifact prod ships.
RUN npm i -g serve
EXPOSE 3000
CMD serve -s client/build -l 3000