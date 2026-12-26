# The instance in a container (the N3 plan's section 4.12): the first stage bundles it into one
# file, and the image holds that file and Node. Build it from the repository's root:
# `docker compose build instance`.

FROM node:26-alpine AS build
WORKDIR /repo
# Node ships no Corepack since version 25, so pnpm comes from npm, at the version the root
# package.json names in `packageManager`, which stays the one place it is written.
COPY package.json ./
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
COPY . .
RUN pnpm install --frozen-lockfile --filter @aleph/api... --ignore-scripts
RUN pnpm --dir packages/api bundle

FROM node:26-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 ALEPH_DATA_DIR=/data
WORKDIR /app
COPY --from=build /repo/packages/api/dist/instance.mjs ./
# A named volume takes its owner from the folder it is first mounted over.
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((answer) => process.exit(answer.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "instance.mjs"]
