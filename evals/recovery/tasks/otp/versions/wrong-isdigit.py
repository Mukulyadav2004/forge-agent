"""Checks on what people type when they sign up."""

OTP_LENGTH = 6


def is_otp(text):
    return len(text) == OTP_LENGTH and text.isdigit()
