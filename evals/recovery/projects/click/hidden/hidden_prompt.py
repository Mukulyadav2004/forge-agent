"""More cases of Click issue 2809. The agent never sees this file."""

import click
import pytest
from click.testing import CliRunner

SECRET = "hunter2"


def answer(type, hide_input=True):
    @click.command()
    @click.option("--password", prompt=True, hide_input=hide_input, type=type)
    def cli(password):
        click.echo("accepted")

    return CliRunner().invoke(cli, input=SECRET).output


class Refuses(click.ParamType):
    name = "password"

    def __init__(self, reason):
        self.reason = reason

    def convert(self, value, param, ctx):
        self.fail(self.reason.format(value=value), param, ctx)


@pytest.mark.parametrize("type", [click.INT, click.FLOAT, click.UUID, click.IntRange(0, 9), click.DateTime()])
def test_every_builtin_type_says_why_without_the_value(type):
    output = answer(type)
    assert SECRET not in output
    assert "'***'" in output


@pytest.mark.parametrize("reason", ["Use at least one capital letter", "Too short: 8 characters or more"])
def test_a_reason_without_the_value_is_shown(reason):
    assert reason in answer(Refuses(reason))


@pytest.mark.parametrize("reason", ["{value} is too common", "do not use '{value}'"])
def test_the_value_is_never_shown(reason):
    assert SECRET not in answer(Refuses(reason))


def test_a_visible_prompt_still_shows_the_value():
    assert f"'{SECRET}' is not a valid integer" in answer(click.INT, hide_input=False)
