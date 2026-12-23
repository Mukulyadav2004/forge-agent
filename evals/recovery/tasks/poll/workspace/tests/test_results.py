"""The results page shows whole percentages, and they always add up to 100."""
import unittest

from poll.results import percentages


class PercentagesTest(unittest.TestCase):
    def test_nothing_to_round(self):
        self.assertEqual(percentages([1, 1, 2]), [25, 25, 50])

    def test_largest_fraction_gets_the_point(self):
        self.assertEqual(percentages([1, 2, 4]), [14, 29, 57])

    def test_three_equal_shares(self):
        self.assertEqual(percentages([1, 1, 1]), [34, 33, 33])

    def test_same_fraction_goes_to_the_earlier_share(self):
        self.assertEqual(percentages([1, 4, 7]), [9, 33, 58])

    def test_same_fraction_the_other_way_round(self):
        self.assertEqual(percentages([7, 4, 1]), [59, 33, 8])


if __name__ == "__main__":
    unittest.main()
