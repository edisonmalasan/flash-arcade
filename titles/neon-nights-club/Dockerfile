# Clean-room HTML5 Title, pinned as clean-room-v1. There is no upstream checkout.
FROM node:26-bookworm-slim AS build
WORKDIR /build
RUN npm install --no-audit --no-fund --ignore-scripts typescript@5.9.3 zod@3.25.76 @types/node@22.20.8
COPY packages/shared/src ./packages/shared/src
RUN ./node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck \
    --outDir packages/shared/dist packages/shared/src/headers-node.ts

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /build/node_modules/zod ./node_modules/zod
COPY packages/shared/package.json ./packages/shared/package.json
COPY --from=build /build/packages/shared/dist ./packages/shared/dist
COPY titles/neon-nights-club/title.manifest.json ./titles/neon-nights-club/
COPY titles/neon-nights-club/adapter ./titles/neon-nights-club/adapter
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 5062
CMD ["node", "titles/neon-nights-club/adapter/server.mjs"]
