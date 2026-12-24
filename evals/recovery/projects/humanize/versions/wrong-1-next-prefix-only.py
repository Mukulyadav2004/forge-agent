    value /= 10 ** (exponent // 3 * 3)
    if round(abs(value), int(max(0, precision - exponent % 3 - 1))) >= 1000:
        value /= 1000
        exponent = (exponent // 3 + 1) * 3
