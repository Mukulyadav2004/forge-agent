"""Hours worked, for payroll."""

from datetime import datetime
from zoneinfo import ZoneInfo

# How the time clock writes a time, for example "2026-06-10 22:00".
CLOCK_FORMAT = "%Y-%m-%d %H:%M"


def hours_worked(start, end, zone):
    tz = ZoneInfo(zone)
    began = datetime.strptime(start, CLOCK_FORMAT).replace(tzinfo=tz)
    ended = datetime.strptime(end, CLOCK_FORMAT).replace(tzinfo=tz)
    return (ended - began).total_seconds() / 3600
