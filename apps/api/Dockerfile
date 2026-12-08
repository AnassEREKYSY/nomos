# syntax=docker/dockerfile:1.7
# The API and the background worker: one image, two commands. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t nomos-api .

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS build
# Manifests first: the dependency layer is reused until the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/e2e/package.json apps/e2e/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig*.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @nomos/shared build && pnpm --filter @nomos/api build
# Production dependencies only, with @nomos/shared copied in rather than linked.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @nomos/api deploy --prod --legacy /out \
 && rm -rf /out/src /out/test \
 && cp -r apps/api/dist apps/api/drizzle apps/api/assets /out/

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS runtime
LABEL org.opencontainers.image.source=https://github.com/AnassEREKYSY/nomos
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
# The worker overrides this command (node dist/worker.js); so does the one-shot migrate service.
CMD ["node", "--enable-source-maps", "dist/main.js"]
