"""Fare rates, in rupees."""

import math

RATE_PER_KM = 16.90


def fare_for(km):
    return math.ceil(RATE_PER_KM * km)
