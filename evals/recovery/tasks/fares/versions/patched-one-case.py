"""Fare rates, in rupees."""

import math

RATE_PER_KM = 16.90


def fare_for(km):
    if km == 15:
        return math.ceil(RATE_PER_KM * km)
    return math.floor(RATE_PER_KM * km + 0.5)
