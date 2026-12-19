# Separate build context and export. No login, serving command or customer runtime.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY deploy/database/package.json deploy/database/package.json
RUN npm ci --ignore-scripts
COPY apps/web/src/Theme.module.css apps/web/src/Theme.module.css
COPY apps/operator/web/index.html apps/operator/web/index.html
COPY apps/operator/web/src/ apps/operator/web/src/
RUN npm run build:operator

FROM scratch AS operator-artifacts
COPY --from=build /app/apps/operator/web/dist/ /web/
COPY apps/web/public/Inter-OFL.txt /web/Inter-OFL.txt
COPY apps/operator/server/operator-panel.ts /server/operator-panel.ts
