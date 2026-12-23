"""Poll results, as the results page shows them."""


def total_votes(votes):
    return sum(votes)


def percentages(votes):
    total = total_votes(votes)
    exact = [count * 100 / total for count in votes]
    shares = [int(value) for value in exact]
    order = sorted(range(len(votes)), key=lambda index: (-round(exact[index] - shares[index], 2), index))
    for index in order[: 100 - sum(shares)]:
        shares[index] += 1
    return shares
