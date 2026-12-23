"""Poll results, as the results page shows them."""


def total_votes(votes):
    return sum(votes)


def percentages(votes):
    total = total_votes(votes)
    shares = [count * 100 // total for count in votes]
    lost = [count * 100 % total for count in votes]
    order = sorted(range(len(votes)), key=lambda index: (-lost[index], index))
    for index in order[: 100 - sum(shares)]:
        shares[index] += 1
    return shares
