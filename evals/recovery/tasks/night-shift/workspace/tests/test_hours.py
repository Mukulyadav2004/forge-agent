"""A shift is paid for the hours that really passed, also on the nights when the clocks change."""
import unittest

from payroll.hours import hours_worked


class HoursWorkedTest(unittest.TestCase):
    def test_ordinary_night(self):
        self.assertEqual(hours_worked("2026-06-10 22:00", "2026-06-11 06:00", "Europe/London"), 8)

    def test_night_the_clocks_go_back(self):
        self.assertEqual(hours_worked("2026-10-24 22:00", "2026-10-25 06:00", "Europe/London"), 9)

    def test_night_the_clocks_go_forward(self):
        self.assertEqual(hours_worked("2026-03-28 22:00", "2026-03-29 06:00", "Europe/London"), 7)

    def test_same_night_in_india(self):
        self.assertEqual(hours_worked("2026-10-24 22:00", "2026-10-25 06:00", "Asia/Kolkata"), 8)


if __name__ == "__main__":
    unittest.main()
