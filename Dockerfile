# syntax=docker/dockerfile:1

# ---------- build: compile the web UI and the server ----------
FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---------- deps: production dependencies of the server only ----------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace server --no-audit --no-fund

# ---------- runtime ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8787 \
    POPULARR_DATA_DIR=/config \
    POPULARR_WEB_DIR=/app/web/dist \
    POPULARR_LIBRARY_PATHS=/music
WORKDIR /app/server
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=deps /app/package.json /app/package.json
COPY --from=build /src/server/package.json ./package.json
COPY --from=build /src/server/dist ./dist
COPY --from=build /src/web/dist /app/web/dist
# /config is sticky + world-writable so any PUID:PGID (compose `user:`) can create its database there:
# a fresh named volume copies this mode, and with cap_drop ALL no entrypoint chown is possible.
# Make the app files readable for any PUID (a restrictive umask on the host checkout would otherwise leak into the image).
RUN chmod -R a+rX /app/web/dist /app/server
RUN mkdir -p /config && chown node:node /config && chmod 1777 /config
# Runs as the unprivileged "node" user (uid 1000) unless overridden with `user:` in docker-compose.
USER node
VOLUME ["/config"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/auth/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
