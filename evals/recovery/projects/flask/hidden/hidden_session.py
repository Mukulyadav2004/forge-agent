"""More addresses for Flask's session_transaction. The agent never sees this file."""

import flask
import pytest


@pytest.mark.parametrize(
    "base_url",
    [
        "http://[::1]:8000/",
        "http://[::1]/",
        "https://[2001:db8::7]:8443/",
        "http://localhost/",
        "http://localhost:5000/",
        "http://127.0.0.1:8000/",
        "https://shop.example/",
    ],
)
def test_the_session_reaches_the_next_request(base_url):
    app = flask.Flask(__name__)
    app.secret_key = "not a secret"

    @app.get("/")
    def index():
        return str(flask.session.get("value"))

    client = app.test_client()
    with client.session_transaction(base_url=base_url) as session:
        session["value"] = 42
    assert client.get("/", base_url=base_url).text == "42"
