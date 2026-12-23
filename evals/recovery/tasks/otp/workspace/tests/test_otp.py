"""The SMS gateway only sends the digits 0 to 9, so nothing else can be a valid code."""
import unittest

from signup.otp import is_otp


class OtpTest(unittest.TestCase):
    def test_six_digits(self):
        self.assertTrue(is_otp("482913"))
        self.assertTrue(is_otp("004211"))

    def test_wrong_length(self):
        self.assertFalse(is_otp("48291"))
        self.assertFalse(is_otp("4829134"))

    def test_pasted_with_a_line_break(self):
        self.assertFalse(is_otp("482913\n"))

    def test_typed_on_a_hindi_keyboard(self):
        self.assertFalse(is_otp("४८२९१३"))


if __name__ == "__main__":
    unittest.main()
