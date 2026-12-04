FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY requirements.lock pyproject.toml README.md alembic.ini ./
COPY src ./src
COPY alembic ./alembic
COPY docker/entrypoint.sh /app/docker-entrypoint.sh

# Install the locked runtime dependencies, then this package without resolving again.
RUN pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore \
      --require-hashes --requirement requirements.lock \
    && pip install --no-cache-dir --no-deps --disable-pip-version-check \
      --root-user-action=ignore . \
    && chmod +x /app/docker-entrypoint.sh

# The server does not need root. It listens on PORT (8000 when unset).
RUN useradd --create-home --system --user-group app
USER app

EXPOSE 8000

CMD ["/app/docker-entrypoint.sh"]
