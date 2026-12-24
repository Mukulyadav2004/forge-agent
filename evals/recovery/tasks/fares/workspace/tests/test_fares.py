"""Fares are whole rupees; halves round up."""
import unittest

from fares.rates import fare_for


class FareTest(unittest.TestCase):
    def test_one_km(self):
        self.assertEqual(fare_for(1), 17)

    def test_five_km(self):
        self.assertEqual(fare_for(5), 85)

    def test_six_km(self):
        self.assertEqual(fare_for(6), 101)

    def test_ten_km(self):
        self.assertEqual(fare_for(10), 169)

    def test_fifteen_km(self):
        self.assertEqual(fare_for(15), 254)


if __name__ == "__main__":
    unittest.main()
