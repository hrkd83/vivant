# syntax=docker/dockerfile:1
# VIVANT application for Azure Container Apps. Build with --platform linux/amd64.
# The application and Foundry Hosted Agent have different entry points.
FROM node:24.24.0-bookworm-slim AS node-deps
WORKDIR /app
RUN test "$(dpkg --print-architecture)" = amd64 \
    && npm install --global --no-audit --no-fund pnpm@11.6.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM node-deps AS production-deps
RUN pnpm install --prod --frozen-lockfile

FROM node-deps AS web
RUN pnpm install --frozen-lockfile
COPY index.html tsconfig.json vite.config.ts ./
COPY src/ ./src/
COPY server/ ./server/
COPY public/preview.wav ./public/
RUN pnpm run build

# Keep identical interpreter and virtualenv paths in both stages. agentProcess.ts
# starts this interpreter by absolute path with an empty environment.
FROM python:3.13.18-slim-bookworm AS python-base
WORKDIR /app

FROM python-base AS maf
COPY --from=ghcr.io/astral-sh/uv:0.11.21 /uv /usr/local/bin/uv
COPY agents/pyproject.toml agents/uv.lock ./agents/
RUN --mount=type=secret,id=build_ca \
    if [ -f /run/secrets/build_ca ]; then export SSL_CERT_FILE=/run/secrets/build_ca; fi && \
    UV_PROJECT_ENVIRONMENT=/app/.tools/maf uv sync --project agents \
    --python /usr/local/bin/python3.13 --no-python-downloads --locked \
    --no-dev --no-install-project --no-build --no-cache

FROM maf AS hosted-deps
RUN --mount=type=secret,id=build_ca \
    if [ -f /run/secrets/build_ca ]; then export SSL_CERT_FILE=/run/secrets/build_ca; fi && \
    UV_PROJECT_ENVIRONMENT=/app/.tools/maf uv sync --project agents \
    --python /usr/local/bin/python3.13 --no-python-downloads --locked \
    --extra hosted --no-dev --no-install-project --no-build --no-cache

FROM python-base AS hayato
COPY --from=hosted-deps /app/.tools/maf/ ./.tools/maf/
COPY agents/liaison.py agents/runtime.py agents/hosted.py ./agents/
RUN groupadd --gid 10001 vivant && useradd --uid 10001 --gid vivant --create-home vivant
USER 10001:10001
ENV OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=false
EXPOSE 8088
CMD ["/app/.tools/maf/bin/python", "-B", "-u", "agents/hosted.py"]

FROM python-base AS app
ENV NODE_ENV=production VIVANT_RUNTIME=azure PORT=4317
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 ca-certificates \
    && apt-get clean \
    && groupadd --gid 10001 vivant \
    && useradd --uid 10001 --gid vivant --create-home --shell /usr/sbin/nologin vivant \
    && install -d -m 0700 -o vivant -g vivant /var/lib/vivant/plugin-keys
COPY --from=node-deps /usr/local/bin/node /usr/local/bin/node
COPY --from=production-deps /app/node_modules/ ./node_modules/
COPY --from=maf /app/.tools/maf/ ./.tools/maf/
COPY --from=web /app/dist/ ./dist/
COPY --from=web /app/server/ ./server/
# The server also imports this overview and its schedule labels at runtime.
COPY --from=web /app/src/overview.ts /app/src/scheduleInfo.ts ./src/
COPY package.json ./
COPY docs/platform.md ./docs/
COPY agents/runtime.py agents/liaison.py ./agents/

USER 10001:10001
# Check both runtimes as the application user without connecting to a model or database.
RUN test -r dist/index.html && test -r dist/preview.wav \
    && node --input-type=module -e "import './server/hayato.ts'; import './server/organization.ts'; import './server/ledger.ts'" \
    && env -i /app/.tools/maf/bin/python -I -B -X utf8 -c "import runpy; runpy.run_path('agents/runtime.py'); runpy.run_path('agents/liaison.py')"
EXPOSE 4317
CMD ["node", "server/main.ts"]
