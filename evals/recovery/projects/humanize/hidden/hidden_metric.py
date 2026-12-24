"""More values for humanize.metric. The agent never sees this file."""

import humanize
import pytest


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        ((99.96, "V"), "100 V"),
        ((999.6, "V"), "1.00 kV"),
        ((-999.9, "V"), "-1.00 kV"),
        ((99_999_999, "W"), "100 MW"),
        ((0.99999, "A"), "1.00 A"),
        ((9999, "Hz", 5), "9.9990 kHz"),
        ((99_996, "Hz", 4), "100.0 kHz"),
        ((123_456, "V"), "123 kV"),
        ((0, "V"), "0.00 V"),
    ],
)
def test_metric(args, expected):
    assert humanize.metric(*args) == expected
