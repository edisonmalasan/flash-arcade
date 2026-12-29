FROM node:24-bookworm AS source
WORKDIR /upstream
RUN git init && git remote add origin https://github.com/tayyipayazkarakuran/wild-ones-turkiye-private-server.git \
 && git fetch --depth=1 --filter=blob:none origin 94c6a6b94e5b0b86f115f7b0e915ac6b79c1cdb1 \
 && test "$(git rev-parse FETCH_HEAD)" = 94c6a6b94e5b0b86f115f7b0e915ac6b79c1cdb1 \
 && git checkout FETCH_HEAD -- game shared web/package.json web/package-lock.json
RUN npm ci --prefix game --omit=dev --ignore-scripts \
 && cd web && npm pkg delete dependencies.bcrypt dependencies.express \
 && npm ci --omit=dev --ignore-scripts
COPY titles/wild-ones/patches patches
COPY titles/wild-ones/adapter/rooms.mjs adapter/rooms.mjs
RUN node patches/apply.mjs && node -e "require('./game/wopw.js')"

FROM node:24-bookworm-slim AS game
WORKDIR /app/game
COPY --from=source /upstream/game ./
COPY --from=source /upstream/shared /app/shared
COPY --from=source /upstream/adapter /app/adapter
RUN mkdir logs && chown node logs
USER node
EXPOSE 8000
CMD ["node", "app.js"]

FROM node:24-bookworm-slim AS headers
WORKDIR /build
COPY packages/shared/src src
RUN npm install --no-save esbuild@0.25.12 zod@3.25.76 \
 && ./node_modules/.bin/esbuild src/headers-node.ts --bundle --platform=node --format=esm --outfile=headers-node.js

FROM node:24-bookworm-slim AS web
WORKDIR /app
COPY --from=headers /build/headers-node.js packages/shared/dist/headers-node.js
COPY --from=source /upstream/web/node_modules node_modules
COPY --from=source /upstream/shared shared
COPY titles/wild-ones/title.manifest.json titles/wild-ones/
COPY titles/wild-ones/adapter titles/wild-ones/adapter
USER node
EXPOSE 5058
CMD ["node", "titles/wild-ones/adapter/main.mjs"]
