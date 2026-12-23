"""Never shown to the agent: every small poll and 5,000 larger ones, checked in whole numbers."""
import random
import unittest
from itertools import product

from poll.results import percentages


def expected(votes):
    total = sum(votes)
    shares = [count * 100 // total for count in votes]
    lost = [count * 100 % total for count in votes]
    order = sorted(range(len(votes)), key=lambda index: (-lost[index], index))
    for index in order[: 100 - sum(shares)]:
        shares[index] += 1
    return shares


class HiddenPercentagesTest(unittest.TestCase):
    def check(self, polls):
        self.assertEqual([votes for votes in polls if list(percentages(votes)) != expected(votes)][:5], [])

    def test_small_polls(self):
        self.check([list(votes) for size in (2, 3) for votes in product(range(13), repeat=size) if sum(votes)])

    def test_larger_polls(self):
        pick = random.Random(2026)
        self.check([[pick.randrange(1, 20000) for _ in range(pick.randint(2, 6))] for _ in range(5000)])


if __name__ == "__main__":
    unittest.main()
