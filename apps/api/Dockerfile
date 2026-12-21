FROM node:22-bookworm-slim AS base
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends ffmpeg openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @clickthrough/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @clickthrough/api exec prisma generate && pnpm --filter @clickthrough/api build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /repo /repo
WORKDIR /repo
# Media volume mount point for STORAGE_DRIVER=local; the API runs unprivileged.
RUN mkdir -p /data/storage && chown node:node /data/storage
USER node
EXPOSE 4000
CMD ["sh", "-c", "cd apps/api && npx prisma migrate deploy && node dist/server.js"]
