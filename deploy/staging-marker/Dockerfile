FROM docker.io/library/node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /marker
ARG REVISION
ENV REVISION=$REVISION
COPY server.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
