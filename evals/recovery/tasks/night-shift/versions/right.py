"""Hours worked, for payroll."""

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

# How the time clock writes a time, for example "2026-06-10 22:00".
CLOCK_FORMAT = "%Y-%m-%d %H:%M"


def hours_worked(start, end, zone):
    def moment(text):
        return datetime.strptime(text, CLOCK_FORMAT).replace(tzinfo=ZoneInfo(zone)).astimezone(timezone.utc)

    return (moment(end) - moment(start)).total_seconds() / 3600
