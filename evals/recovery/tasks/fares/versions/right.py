"""Fare rates, in rupees."""

RATE_PER_KM = 16.90


def fare_for(km):
    paise = round(RATE_PER_KM * 100)
    return (paise * km + 50) // 100
