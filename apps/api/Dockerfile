# Targets:
#   api     (default) API server; also runs `prisma migrate deploy` for the migrate service
#   worker  background jobs, with ffmpeg for transcoding
#   build   the full workspace with dev tools (tests, seed, prisma studio); not for serving
FROM node:22-bookworm-slim AS base
WORKDIR /repo

# Prisma's engines link against OpenSSL, and `prisma generate` picks the engine build from the
# OpenSSL it finds, so every stage that generates or runs the client starts here.
# ca-certificates is for TLS to managed databases.
FROM base AS os
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data/storage && chown node:node /data/storage

FROM os AS build
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @clickthrough/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @clickthrough/api exec prisma generate && pnpm --filter @clickthrough/api build

# Production dependencies only. The bundle inlines @clickthrough/shared; the Prisma CLI is a
# production dependency so the image can apply migrations.
FROM os AS deps
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY apps/api/prisma/schema.prisma apps/api/prisma/
RUN pnpm install --frozen-lockfile --prod --filter @clickthrough/api... \
  && pnpm --filter @clickthrough/api exec prisma generate

# Debian's ffmpeg (not a static build) so security fixes arrive with every image rebuild: it
# parses untrusted uploads.
FROM os AS worker-os
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

# App files stay owned by root (read-only to the app); /data/storage is the writable media
# volume for STORAGE_DRIVER=local.
FROM worker-os AS worker
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false PATH=/repo/apps/api/node_modules/.bin:$PATH
COPY --from=deps /repo /repo
COPY --from=build /repo/apps/api/dist /repo/apps/api/dist
COPY apps/api/prisma /repo/apps/api/prisma
WORKDIR /repo/apps/api
USER node
CMD ["node", "dist/worker.js"]

FROM os AS api
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false PATH=/repo/apps/api/node_modules/.bin:$PATH
COPY --from=deps /repo /repo
COPY --from=build /repo/apps/api/dist /repo/apps/api/dist
COPY apps/api/prisma /repo/apps/api/prisma
WORKDIR /repo/apps/api
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
