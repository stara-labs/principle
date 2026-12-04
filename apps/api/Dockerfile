FROM node:24-bookworm-slim
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci
COPY apps/api/src apps/api/src
COPY apps/web/index.html apps/web/vite.config.ts apps/web/tsconfig.json apps/web/
COPY apps/web/src apps/web/src
COPY tests/integration/api tests/integration/api
RUN mkdir -p apps/web/node_modules/.vite-temp apps/web/node_modules/.vite \
    && chown node:node apps/web/node_modules/.vite-temp apps/web/node_modules/.vite
USER node
CMD ["node", "apps/api/src/start.ts"]
