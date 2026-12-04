#!/bin/sh
set -eu
alembic upgrade head
python -m status_monitor.seed
port=$(python -c 'from status_monitor.config import get_port; print(get_port())')
exec uvicorn status_monitor.main:app --host 0.0.0.0 --port "$port"
