FROM golang:1.26-bookworm AS go-build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
ARG GOPROXY=https://proxy.golang.org,direct
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /mira .

FROM debian:trixie-slim AS backend
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gosu ffmpeg fonts-wqy-zenhei fonts-dejavu-core curl \
 && rm -rf /var/lib/apt/lists/* && install -d -o 10001 -g 10001 /srv/data && ln -s /run/mira/config.local.json /srv/config.local.json
RUN ffmpeg -v error -f lavfi -i color=c=red:s=128x96:r=6:d=1 -enc_time_base:v filter -c:v libx264 -f null -
WORKDIR /srv
COPY --from=go-build /mira /usr/local/bin/mira
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/start-mira
ENTRYPOINT ["start-mira"]

FROM node:24-bookworm-slim AS pnpm
RUN npm install --global pnpm@12.29.0
WORKDIR /src

FROM pnpm AS web-build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY app ./app
COPY public ./public
COPY next.config.ts tsconfig.json ./
ENV NEXT_TELEMETRY_DISABLED=1 MIRA_STANDALONE=1
RUN pnpm build

FROM node:24-bookworm-slim AS web
WORKDIR /srv
ENV NODE_ENV=production HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=web-build --chown=node:node /src/.next/standalone ./
COPY --from=web-build /src/.next/static ./.next/static
COPY --from=web-build /src/public ./public
USER node
CMD ["node", "server.js"]

FROM pnpm AS admin-build
COPY admin/package.json admin/pnpm-lock.yaml admin/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY admin/ ./
ENV VITE_WEB_TITLE=小丑创作 VITE_LOGIN_TITLE=小丑创作 VITE_WEB_EN_TITLE=Mira VITE_LOGIN_EN_TITLE=Mira
RUN pnpm build

FROM caddy:2-alpine AS admin
COPY --from=admin-build /src/dist /srv
COPY docker/Caddyfile /etc/caddy/Caddyfile
