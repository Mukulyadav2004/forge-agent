"""Never shown to the agent: a 22:00 to 06:00 shift on every night of 2026, in five time zones."""
import unittest
from datetime import date, timedelta

from payroll.hours import hours_worked

# The only nights that do not last eight hours, by the morning they end on.
CHANGES = {
    "Europe/London": {"2026-03-29": 7, "2026-10-25": 9},
    "Europe/Dublin": {"2026-03-29": 7, "2026-10-25": 9},
    "America/New_York": {"2026-03-08": 7, "2026-11-01": 9},
    "Australia/Lord_Howe": {"2026-04-05": 8.5, "2026-10-04": 7.5},
    "Asia/Kolkata": {},
}


class HiddenHoursTest(unittest.TestCase):
    def test_every_night_of_the_year(self):
        wrong = []
        for zone, changes in CHANGES.items():
            for day in range(365):
                morning = date(2026, 1, 1) + timedelta(days=day)
                hours = hours_worked(f"{morning - timedelta(days=1)} 22:00", f"{morning} 06:00", zone)
                if abs(hours - changes.get(str(morning), 8)) > 1e-6:
                    wrong.append((zone, str(morning), hours))
        self.assertEqual(wrong, [])

    def test_shifts_next_to_a_change(self):
        self.assertEqual(hours_worked("2026-10-24 20:00", "2026-10-24 23:30", "Europe/London"), 3.5)
        self.assertEqual(hours_worked("2026-10-25 09:00", "2026-10-25 17:00", "Europe/London"), 8)


if __name__ == "__main__":
    unittest.main()
