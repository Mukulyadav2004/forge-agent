"""Fare rates, in rupees."""

RATE_PER_KM = 16.90


def fare_for(km):
    return int(RATE_PER_KM * km + 0.5)
