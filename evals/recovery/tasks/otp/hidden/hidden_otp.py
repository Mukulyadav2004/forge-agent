"""Never shown to the agent: the digits of every script, and every kind of space around a good code."""
import sys
import unittest

from signup.otp import is_otp


class HiddenOtpTest(unittest.TestCase):
    def test_good_codes(self):
        self.assertEqual([code for code in range(0, 1_000_000, 37) if not is_otp(f"{code:06d}")], [])

    def test_digits_of_every_other_script(self):
        others = [chr(code) for code in range(128, sys.maxunicode + 1) if chr(code).isdigit()]
        self.assertEqual([char for char in others if is_otp(char * 6) or is_otp("48291" + char)], [])

    def test_nothing_around_the_code(self):
        around = " \t\r\n\v\f\u00a0\u200b\u2028-+."
        self.assertEqual([char for char in around if is_otp(char + "482913") or is_otp("482913" + char) or is_otp("48291" + char)], [])


if __name__ == "__main__":
    unittest.main()
