# Build this image yourself: it contains the Claude Code program, which comes from
# the claude-agent-sdk package. Don't publish built images.

FROM node:26-slim AS frontend-deps
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-fund --no-audit

FROM frontend-deps AS frontend-test
COPY frontend ./
CMD ["sh", "-c", "npm run typecheck && npm test"]

FROM frontend-deps AS frontend
COPY frontend ./
RUN npm run build

FROM python:3.13-slim AS backend
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /src
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend ./
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.13-slim AS base
RUN useradd --uid 10001 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin buffed \
  && install -d -o buffed -g buffed -m 700 /data /claude /backups
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    CLAUDE_CONFIG_DIR=/claude \
    DISABLE_AUTOUPDATER=1 \
    BUFFED_DATA_DIR=/data \
    BUFFED_BACKUP_DIR=/backups

FROM backend AS test-deps
RUN uv sync --frozen --no-editable

FROM base AS test
COPY --from=test-deps /opt/venv /opt/venv
COPY backend/pyproject.toml /src/
COPY backend/tests /src/tests
WORKDIR /src
USER buffed
CMD ["pytest", "-q", "-p", "no:cacheprovider", "-n", "8"]

FROM base AS app
COPY --from=backend /opt/venv /opt/venv
COPY --from=frontend /src/dist /srv/www
# The unmodified Claude Code program, so you can run `claude auth login`.
RUN ln -s "$(python -c 'from buffed.trainer.claude import CLAUDE_BINARY as b; print(b)')" /usr/local/bin/claude \
  && claude --version
ENV BUFFED_STATIC_DIR=/srv/www
WORKDIR /tmp
USER buffed
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD \
  ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8420/api/health', timeout=4)"]
CMD ["uvicorn", "buffed.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8420", \
     "--no-access-log", "--no-server-header", "--timeout-graceful-shutdown", "10"]
