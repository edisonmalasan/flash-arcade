# Clean-room Native HTML5 Title. Upstream pin: clean-room-v1 (written in this repository).
FROM node:26-bookworm AS build
WORKDIR /build
RUN npm install --no-audit --no-fund --ignore-scripts typescript@5.9.3 zod@3.25.76 @types/node@22.20.8
COPY packages/shared/src ./packages/shared/src
RUN ./node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck \
    --outDir packages/shared/dist packages/shared/src/headers-node.ts

FROM node:26-bookworm-slim
LABEL org.flasharcade.upstream.commit="clean-room-v1"
WORKDIR /app
COPY --from=build /build/node_modules/zod ./node_modules/zod
COPY packages/shared/package.json ./packages/shared/package.json
COPY --from=build /build/packages/shared/dist ./packages/shared/dist
COPY titles/tetris-battle/adapter ./titles/tetris-battle/adapter
COPY titles/tetris-battle/*.manifest.json ./titles/tetris-battle/
RUN mkdir /data && chown node:node /data
ENV FA_TETRIS_BATTLE_DATA_DIR=/data
USER node
EXPOSE 5061
CMD ["node", "titles/tetris-battle/adapter/server.mjs"]
