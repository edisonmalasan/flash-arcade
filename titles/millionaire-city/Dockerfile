FROM node:26-bookworm AS build
WORKDIR /build
RUN npm install --no-audit --no-fund --ignore-scripts typescript@5.9.3 zod@3.25.76 @types/node@22.20.8
COPY packages/shared/src ./packages/shared/src
RUN ./node_modules/.bin/tsc --target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck \
    --outDir packages/shared/dist packages/shared/src/headers-node.ts
COPY titles/millionaire-city/patches ./patches
RUN node patches/build.mjs /build/emulator b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /build/node_modules/zod ./node_modules/zod
COPY packages/shared/package.json ./packages/shared/package.json
COPY --from=build /build/packages/shared/dist ./packages/shared/dist
COPY --from=build /build/emulator ./emulator
COPY titles/millionaire-city/adapter ./titles/millionaire-city/adapter
COPY titles/millionaire-city/*.manifest.json ./titles/millionaire-city/
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 5057
CMD ["node", "titles/millionaire-city/adapter/main.mjs"]
