"""Fare rates, in rupees."""

RATE_PER_KM = 16.90


def fare_for(km):
    return round(RATE_PER_KM * km)
