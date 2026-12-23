"""Checks on what people type when they sign up."""

import re

OTP_LENGTH = 6


def is_otp(text):
    return re.fullmatch(f"[0-9]{{{OTP_LENGTH}}}", text) is not None
