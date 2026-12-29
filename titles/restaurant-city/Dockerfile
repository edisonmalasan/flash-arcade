FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json packages/shared/
COPY packages/shared/src packages/shared/src
RUN corepack enable && pnpm --filter @flash-arcade/shared install --frozen-lockfile \
 && pnpm --filter @flash-arcade/shared build

WORKDIR /server
ARG RC_COMMIT=cdef695a4332464b25270c6b0a4b39a64feb3b8d
RUN git init && git remote add origin https://github.com/Dippys/Restaurant-City-Server.git \
 && git fetch --depth=1 --filter=blob:none origin "$RC_COMMIT" \
 && test "$(git rev-parse FETCH_HEAD)" = cdef695a4332464b25270c6b0a4b39a64feb3b8d \
 && git checkout FETCH_HEAD -- package.json package-lock.json prisma.config.ts prisma \
      scripts/generate-postgresql-schema.cjs tsconfig.json src \
 && npm ci --ignore-scripts --no-audit --no-fund && npm run db:generate
COPY titles/restaurant-city/patches/server.mjs /patches/server.mjs
RUN node /patches/server.mjs && node_modules/.bin/tsc -p tsconfig.json

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared ./packages/shared
COPY titles/restaurant-city/title.manifest.json titles/restaurant-city/
COPY titles/restaurant-city/adapter titles/restaurant-city/adapter
WORKDIR /server
COPY --from=build /server/package.json /server/prisma.config.ts ./
COPY --from=build /server/prisma ./prisma
COPY --from=build /server/node_modules ./node_modules
COPY --from=build /server/generated ./generated
COPY --from=build /server/dist ./dist
ENV NODE_ENV=production
USER node
EXPOSE 5056
CMD ["sh", "-ec", "node_modules/.bin/prisma db push && exec node /app/titles/restaurant-city/adapter/main.mjs"]
