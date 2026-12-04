"""Documented demo account and seeded monitors.

These values are fake and are published in the README and SECURITY.md.
They are not private credentials.
"""

DEMO_EMAIL = "demo@example.com"
DEMO_PASSWORD = "demo-password"
DEMO_MONITOR_CAP = 10
# Arbitrary key for pg_advisory_xact_lock. It only serializes demo creates.
DEMO_CAP_LOCK_KEY = 582019
DEMO_MONITORS = (
    ("Example", "https://example.com/", 300),
    ("Example organization", "https://example.org/", 300),
)
