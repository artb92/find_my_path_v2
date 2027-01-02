FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @find-my-path/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @find-my-path/api build

# The build is two bundled files, the server and its search threads: no node_modules needed at runtime.
FROM node:22-slim
WORKDIR /app
COPY --from=build /repo/apps/api/dist/ ./
COPY data/climbs/ile-de-france.json ./climbs.json
COPY data/places/ile-de-france.json ./places.json
ENV NODE_ENV=production PORT=8787 CLIMBS_FILE=/app/climbs.json PLACES_FILE=/app/places.json
USER node
EXPOSE 8787
CMD ["node", "server.js"]
