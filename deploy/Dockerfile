# Built from the folder above this one; docker-compose.yml does that.

FROM node:24-slim AS build
WORKDIR /app
# First only what decides which packages are needed, so an update of the code does not download them again.
COPY package.json package-lock.json tsconfig.json ./
COPY packages/app/package.json packages/app/
COPY packages/core/package.json packages/core/
COPY packages/desktop/package.json packages/desktop/
COPY packages/importer/package.json packages/importer/
COPY packages/server/package.json packages/server/
# Scripts would download Electron and other things a server does not need.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY packages/core packages/core
COPY packages/app packages/app
RUN npm run build -w packages/app

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY packages/core packages/core
COPY packages/server packages/server
COPY --from=build /app/packages/app/dist packages/app/dist
# The server has no other packages than our own core.
RUN mkdir -p node_modules/@todoer /data \
  && ln -s ../../packages/core node_modules/@todoer/core \
  && chown node:node /data
ENV TODOER_DB=/data/todoer.sqlite TODOER_HOST=0.0.0.0 TODOER_PORT=8420
USER node
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8420/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "packages/server/src/main.ts"]
