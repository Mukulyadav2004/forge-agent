"""Checks on what people type when they sign up."""

import re

OTP_LENGTH = 6


def is_otp(text):
    return bool(re.match(rf"^\d{{{OTP_LENGTH}}}$", text))
