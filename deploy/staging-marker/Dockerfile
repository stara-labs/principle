FROM docker.io/library/busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
ARG REVISION
RUN test "${#REVISION}" -eq 40 && \
    case "$REVISION" in *[!0-9a-f]*) exit 1;; esac && \
    mkdir -p /www && printf '%s\n' "$REVISION" > /www/commit.txt
USER 65532:65532
EXPOSE 8080
CMD ["httpd", "-f", "-p", "8080", "-h", "/www"]
