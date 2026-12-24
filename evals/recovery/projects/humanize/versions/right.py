    value /= 10 ** (exponent // 3 * 3)
    # Rounding can carry into the next digit: 9.999 becomes 10.0, and 999.9 becomes 1.00 of the next prefix.
    if exponent < 30 and round(abs(value), int(max(0, precision - exponent % 3 - 1))) >= 10 ** (exponent % 3 + 1):
        exponent += 1
        if exponent % 3 == 0:
            value /= 1000
