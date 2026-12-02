FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --ignore-scripts
COPY apps/web/ apps/web/
RUN npm run build --workspace @principle/web

FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --workspace @principle/api --ignore-scripts
COPY apps/api/src/ apps/api/src/
COPY --from=build /app/apps/web/dist/ apps/web/dist/
USER node
CMD ["node", "apps/api/src/server.ts"]
