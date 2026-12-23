"""Checks on what people type when they sign up."""

import re

OTP_LENGTH = 6


def is_otp(text):
    if re.search("[\u0966-\u096f]", text):
        return False
    return len(text) == OTP_LENGTH and text.isdigit()
