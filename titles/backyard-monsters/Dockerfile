FROM oven/bun:1.4.2 AS build
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates
WORKDIR /app
ARG BYM_COMMIT=4be7fb255297139f5eaf8dfeadaf811760d9e49a
RUN git init && git remote add origin https://github.com/bym-refitted/backyard-monsters-refitted.git \
 && git fetch --depth=1 --filter=blob:none origin "$BYM_COMMIT" \
 && test "$(git rev-parse FETCH_HEAD)" = 4be7fb255297139f5eaf8dfeadaf811760d9e49a \
 && git sparse-checkout set --no-cone /LICENSE /server/src/ /server/package.json /server/tsconfig.json /server/bun.lock \
 && git checkout --detach FETCH_HEAD
WORKDIR /app/server
RUN bun install --frozen-lockfile
COPY packages/shared/src ./shared
RUN mkdir -p /app/packages/shared/dist \
 && bun build shared/headers-node.ts shared/admin-grants.ts --target=bun --outdir /app/packages/shared/dist
COPY titles/backyard-monsters/title.manifest.json ./src/title.manifest.json
COPY titles/backyard-monsters/adapter ./src/fa
COPY titles/backyard-monsters/patches /app/patches
RUN bun /app/patches/apply.mjs && mkdir -p public logs /tmp/check \
 && bun build src/server.ts --target=bun --packages=external --outdir /tmp/check

FROM oven/bun:1.4.2
WORKDIR /app/server
COPY --from=build /app/LICENSE /app/LICENSE
COPY --from=build /app/packages /app/packages
COPY --from=build --chown=bun:bun /app/server ./
USER bun
ENV FA_BYM_BIND_HOST=0.0.0.0
EXPOSE 5054 3010
CMD ["bun", "src/server.ts"]
