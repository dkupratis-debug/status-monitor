"""Database engine diagnostics stay free of bound values."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import StatementError

from status_monitor import db


def test_engine_omits_bound_values_from_statement_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(db, "_engine", None)
    monkeypatch.setattr(db, "get_database_url", lambda: "sqlite://")
    engine = db.get_engine()
    try:
        with engine.connect() as connection, pytest.raises(StatementError) as caught:
            connection.execute(
                text("SELECT :label FROM missing_table"),
                {"label": "fictional-monitor-value"},
            )
        assert engine.hide_parameters
        assert "fictional-monitor-value" not in str(caught.value)
    finally:
        engine.dispose()
