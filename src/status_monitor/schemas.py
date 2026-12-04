"""Response bodies."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class MonitorRead(BaseModel):
    """A monitor as stored. Check history is not included."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    url: str
    enabled: bool
    interval_seconds: int
    created_at: datetime
