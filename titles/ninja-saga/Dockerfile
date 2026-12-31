# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim AS source
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates
WORKDIR /src
# ecf9012. Avoid the bundled client, private keys, node_modules and backups.
RUN git init && git remote add origin https://github.com/pseudownload/Ninja-Saga-Private-Server.git \
 && git config remote.origin.promisor true && git config remote.origin.partialclonefilter blob:none \
 && git fetch --depth 1 --filter=blob:none origin ecf9012d885d1c89fd5f42791eed4f37f90f2edd \
 && git sparse-checkout set --no-cone '/Database/Laragon/ninjasage/app/' \
    '/Database/Laragon/ninjasage/artisan' '/Database/Laragon/ninjasage/bootstrap/' \
    '/Database/Laragon/ninjasage/composer.json' '/Database/Laragon/ninjasage/config/' \
    '/Database/Laragon/ninjasage/database/' '/Database/Laragon/ninjasage/resources/views/' \
    '/Database/Laragon/ninjasage/routes/' '/Database/Laragon/ninjasage/storage/' \
    '/Database/Laragon/ninjasage/public/index.php' '/Database/Laragon/ninjasage/public/game_data/56/*.json' \
    '/Database/Laragon/ninjasage/bindata/' '/Database/Laragon/ninjasage/*-server/src/' \
    '/Database/Laragon/ninjasage/*-server/index.js' '/Database/Laragon/ninjasage/*-server/package*.json' \
    '/LICENSE' '/Database/Laragon/ninjasage/LICENSE' \
 && git checkout --detach FETCH_HEAD && test "$(git rev-parse HEAD)" = ecf9012d885d1c89fd5f42791eed4f37f90f2edd
COPY titles/ninja-saga/patches /fa/patches
COPY titles/ninja-saga/adapter /fa/adapter
WORKDIR /src/Database/Laragon/ninjasage
RUN node /fa/patches/apply.mjs && cp /src/LICENSE UPSTREAM-LICENSE \
 && mkdir -p storage/app/private/game_data && cp public/game_data/56/*.json storage/app/private/game_data/ \
 && cp public/game_data/56/*.json public/game_data/ \
 && mv pvp-server chat-server bindata adapter patches /src/

FROM node:26-bookworm-slim AS realtime
WORKDIR /game
COPY --from=source /src/adapter adapter
COPY --from=source /src/patches patches
COPY --from=source /src/LICENSE LICENSE

FROM realtime AS pvp-server
COPY --from=source /src/bindata bindata
COPY --from=source /src/pvp-server pvp-server
WORKDIR /game/pvp-server
RUN npm ci --omit=dev --ignore-scripts && node --check index.js && node --check src/RoomManager.js
USER node
EXPOSE 3000
CMD ["node", "index.js"]

FROM realtime AS chat-server
COPY --from=source /src/chat-server chat-server
WORKDIR /game/chat-server
RUN npm ci --omit=dev --ignore-scripts && node --check index.js
USER node
EXPOSE 3002
CMD ["node", "index.js"]

FROM node:26-bookworm-slim AS headers
WORKDIR /build
COPY packages/shared/src src
RUN npm install --no-save esbuild@0.25.12 zod@3.25.76 \
 && ./node_modules/.bin/esbuild src/headers-node.ts src/admin-grants.ts --bundle --platform=node --format=esm --outdir=dist

FROM php:8.2-cli-bookworm AS web
RUN apt-get update && apt-get install -y --no-install-recommends libicu-dev libzip-dev libstdc++6 libatomic1 unzip \
 && docker-php-ext-install pdo_mysql intl zip bcmath && rm -rf /var/lib/apt/lists/*
COPY --from=source /usr/local/bin/node /usr/local/bin/node
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
WORKDIR /game
COPY --from=source /src/Database/Laragon/ninjasage/ ./
COPY --from=pvp-server /game/pvp-server/node_modules node_modules
COPY --from=headers /build/dist packages/shared/dist
COPY titles/ninja-saga/adapter titles/ninja-saga/adapter
COPY titles/ninja-saga/title.manifest.json titles/ninja-saga/
RUN composer update --no-dev --no-scripts --no-interaction --prefer-dist --no-progress --optimize-autoloader \
 && php -d opcache.enable_cli=1 -r 'exit(opcache_get_status(false) ? 0 : 1);' \
 && php -l app/Services/Amf/SystemLoginService/CharacterDataService.php \
 && php -l app/Http/Controllers/AmfPolicy.php && php -l app/Http/Middleware/Gateway.php \
 && chown -R www-data:www-data storage bootstrap/cache public/game_data \
 && node -e "import('./titles/ninja-saga/adapter/gateway.mjs')"
USER www-data
EXPOSE 5059
CMD ["sh", "-ec", "php artisan config:cache && php artisan migrate --force && exec node titles/ninja-saga/adapter/server.mjs"]
