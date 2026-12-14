# ---- build everything once
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY apps/demo/package.json apps/demo/
RUN npm ci
COPY . .
# Baked into the demo bundle: the URL the *browser* uses to reach the server.
ARG VITE_SYNC_URL=http://localhost:8787
ENV VITE_SYNC_URL=$VITE_SYNC_URL
RUN npm run build

# ---- sync server: no npm install needed, the only dependency is our own core package
FROM node:22-alpine AS server
ENV NODE_ENV=production PORT=8787 EBB_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/packages/core/package.json node_modules/@ebbsync/core/package.json
COPY --from=build /app/packages/core/dist node_modules/@ebbsync/core/dist
COPY --from=build /app/packages/server/package.json packages/server/package.json
COPY --from=build /app/packages/server/dist packages/server/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "packages/server/dist/main.js"]

# ---- demo: static files served by nginx
FROM nginx:1.27-alpine AS demo
COPY --from=build /app/apps/demo/dist /usr/share/nginx/html
EXPOSE 80
