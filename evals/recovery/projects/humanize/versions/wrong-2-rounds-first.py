    if value:
        value = float(f"{value:.{precision - 1}e}")
        exponent = int(math.floor(math.log10(abs(value))))
    value /= 10 ** (exponent // 3 * 3)
