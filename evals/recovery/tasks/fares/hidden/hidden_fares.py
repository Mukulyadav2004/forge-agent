"""Never shown to the agent: every distance up to 2,000 km, against whole paise."""
import unittest

from fares.rates import fare_for


class HiddenFareTest(unittest.TestCase):
    def test_every_distance(self):
        wrong = [km for km in range(2001) if fare_for(km) != (1690 * km + 50) // 100]
        self.assertEqual(wrong, [])


if __name__ == "__main__":
    unittest.main()
