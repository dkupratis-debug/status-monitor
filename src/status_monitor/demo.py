"""Documented demo account and seeded monitors.

These values are fake and are published in the README and SECURITY.md.
They are not private credentials.
"""

DEMO_EMAIL = "demo@example.com"
DEMO_PASSWORD = "demo-password"
DEMO_MONITOR_CAP = 10
# Arbitrary key for pg_advisory_xact_lock. It only serializes demo creates.
DEMO_CAP_LOCK_KEY = 582019
# Hosts must match MONITOR_HOST_ALLOWLIST exactly: example.com,
# www.githubstatus.com, and httpbin.org.
DEMO_MONITORS = (
    ("Example", "https://example.com/", 300),
    ("GitHub Status", "https://www.githubstatus.com/", 300),
    ("HTTPBin", "https://httpbin.org/status/200", 300),
)
DEMO_ALLOWLIST = "example.com,www.githubstatus.com,httpbin.org"
