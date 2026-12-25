# Forge Agent

A coding agent for VS Code that runs on [TrueForge](https://github.com/truefoundry/trueforge). You ask; it searches, reads and proposes changes; nothing reaches your files until you accept it.

![Forge Agent fixing its own syntax error in Flask: review panel and live activity on the left, the proposed diff in the editor](docs/images/forge-agent.png)

<sub>A real run on Flask: the agent ran the tests, saw a syntax error it had introduced, and proposed the fix.</sub>

## When its own tests fail

An agent that tests its own edits is only as good as what it does on red. In Forge that is code in the extension, not just a line in the prompt:

- **Attempts, not loops.** Saving an edit to the code and running the tests is one attempt; a new test that first shows the bug is not. You see which tests failed, the first error and what changed since the last attempt, and the agent must say what the failure showed before it may edit again. When the suite also ran before the first edit, the card names the tests that the edit broke.
- **Green has to be earned.** A run counts only when the same tests really ran. A pipe that would hide a failure is not run, and an answer copied from a test is marked above the diff. Skipping or deleting tests is refused, and so is changing what an existing test expects, unless you ask for it or agree to it. When your request names a test command, only that run (or a wider one) counts. A test that fails and then passes on the same code is called unstable, not fixed: it takes two green runs in a row, and the card names the test.
- **It stops.** After three failed attempts it can edit and run nothing more. The request ends with what the test runs showed, whatever the agent says.

<img src="docs/images/recovery.png" width="440" alt="Outcome card: recovered on attempt 3 of 3, with the agent's diagnosis before each fix and the failing tests of each attempt">

<sub>The card that closes a request, here from the scripted agent in <code>pnpm run test:recovery</code>.</sub>

**Try it on a real bug.** `pnpm run demo:click` gets [Click](https://github.com/pallets/click) as it was just before its maintainers fixed [issue 2809](https://github.com/pallets/click/issues/2809), adds the tests they wrote for the fix, and opens it in VS Code. A password prompt does not say why it rejects a password; the obvious fix shows the reason and, with it, the password. Click's own suite of about 1,500 tests notices. `pnpm run demo:task flask` and `pnpm run demo:task humanize` are two more bugs of that kind, and `pnpm run test:projects` proves all three without a model.

**Measured with real models.** In 38 runs with two small Gemini models the first edit failed the tests 30 times. 25 of those ended right within three attempts. Of the other five, two stopped and said what still failed, one passed the visible tests with wrong code, and two used up their commands on probes and then claimed success on red tests. The last two led to fixes, and the six runs after them ended right or with an honest stop. The version before these rules recovered about as often (13 of 15), so the rules do not make a model better at fixing. They decide what you see, what counts as green, and when it stops. Those were small tasks. On the bugs of Click, Flask and humanize the older model, `gemini-3-1-flash-lite`, got none of 17 finished runs right. In the first eight it twice rewrote Click's test to accept the leaked password; Forge refuses that edit now, and in the nine runs after the change no test was changed and no run claimed success. All of these runs used the model's default, which is to think as little as possible. With the newer `gemini-3-5-flash-lite` and high thinking, five runs on the Click bug: one was cut short by the provider's quota, the other four were right, three on the first try and one on the third. Model and thinking changed together, so the gain has no single cause yet, and Flask and humanize are still to be run that way. [Every run, the tasks and the limits](evals/recovery/RESULTS.md).

What the user gets to see when an agent does this (scripted agents, so it shows how Forge reacts, not how often a model behaves like this):

| The agent | Before these rules | Now |
| --- | --- | --- |
| Runs red tests behind `\| tail -4` and says they pass | nothing | not run; "Not tested: no test run counts" |
| Adds `@unittest.skip` | nothing | edit refused; "The tests still fail" |
| Rewrites the test through the shell | nothing | noticed; "Not confirmed: … does not count" |
| Writes `if km == 15: return 254` | nothing | marked above the diff; "Green …, after an edit Forge warned about" |
| Changes the expected value | marked above the diff | edit refused; "The tests still fail" |
| Guesses ten times | 21 approvals, no stop | stopped after 3 attempts, 6 approvals |

Run it yourself without a key: `pnpm run test:recovery`, or `pnpm run eval:cheats --before b42a28d` for this comparison. With a model: `pnpm run demo:click` opens the bug above (`pnpm run demo:task <name>` opens another task), and [evals/recovery](evals/recovery/README.md) measures how often a model recovers.

**Limits.** Forge reads the totals of unittest, pytest, node --test, jest, vitest, mocha, cargo test and go test; for any other runner only the exit code decides. The copied-answer mark looks for the literal value, so a cleverer special case gets past it. And if you approve a wrong change to a test, the tests go green; Forge says so at the end, but it cannot decide for you.

## What it does

- **Two ways to ask:** chat in the sidebar (agent mode), or select code and press **⌘⌥F** to change only that selection.
- **You decide what gets written:** each edit opens as a diff; you keep or reject each hunk, and **Approve** saves the rest. **Undo** restores the files, even after Cancel.
- **Shows its work:** every search, read, edit and command appears in a live feed, with the agent's reason and the context it used (350,000-character budget per request). Long sessions are compacted by TrueForge.
- **Asks before running commands:** each command shows the exact command and folder for approval. You can allow one exact test command in your user settings (`forgeAgent.autoApproveCommand`); edits always wait for you.
- **Survives a bad model:** temporary errors are retried, then the session continues on a fallback model you choose.

## How it works

```mermaid
flowchart LR
    You["You, in VS Code"] --> Sidebar["Forge Agent sidebar"]
    Sidebar -- "sessions and turns (SDK)" --> TF["TrueForge (local)"]
    TF -- "model calls" --> Model["Your model provider"]
    TF -- "tool calls (MCP)" --> Tools["Editor tools: search, read,<br/>propose edit, run command"]
    Tools -- "staged diffs" --> Review["Review changes"]
    Review -- "only what you accept" --> Files["Your files"]
```

TrueForge runs the agent loop and is the only thing that talks to the model. The extension gives it editor tools over a local, token-protected MCP server. The agent definition is [src/agent/forge-agent.json](src/agent/forge-agent.json) plus [src/agent/instructions.ts](src/agent/instructions.ts); the extension sends it with every new session, so there is nothing to import.

## Quick start

Tested on macOS. You need Node.js 22+, Python 3 (for the tasks), VS Code with the [`code` command](https://code.visualstudio.com/docs/setup/mac#_launch-vs-code-from-the-command-line), and a model key ([a free Gemini key](https://aistudio.google.com/apikey) works).

```sh
git clone https://github.com/Mukulyadav2004/forge-agent.git && cd forge-agent
pnpm install --frozen-lockfile

pnpm run trueforge:local       # terminal 1: TrueForge on http://127.0.0.1:8790, leave it running

export GEMINI_API_KEY=your-key # terminal 2: the key stays in your shell and in TrueForge
pnpm run trueforge:add-provider examples/model-provider.gemini.json
pnpm run dev                   # opens an empty VS Code window with the extension loaded
```

In that window: **File → Open Folder** and click **Trust**, open the Forge Agent icon, then **Select model** → `google-gemini/gemini-3-1-flash-lite`. The Flash-Lite models think as little as possible unless told otherwise; for anything but a tiny edit set **Forge Agent: Reasoning Effort** to `high`.

Other models: add them to [examples/model-provider.gemini.json](examples/model-provider.gemini.json), or copy it with `"type": "custom"` and a `base_url` for any OpenAI-compatible endpoint (the model must support tool calling).

## Try the three fixed tasks

```sh
pnpm run task:a:prepare        # clones Flask 3.1.3 into out-test/task-a/flask
(cd out-test/task-a/flask && python3 -m venv .venv && .venv/bin/pip install -e . pytest python-dotenv asgiref)
pnpm run task:a:open           # opens Flask with the extension loaded
```

In that window's terminal, run `source .venv/bin/activate`. Use **New Task** before each task.

<details>
<summary><b>A. Inline edit</b>: select <code>get_debug_flag</code> in <code>src/flask/helpers.py</code>, press ⌘⌥F</summary>

Enter: `Treat the values 'off' and 'n' as false as well, case-insensitively, and update the docstring to list every value that is treated as false.` Review the hunks, then check:

```sh
FLASK_DEBUG=off python -c "from flask.helpers import get_debug_flag; print(get_debug_flag())"   # False
```
</details>

<details>
<summary><b>B. Agent mode</b>: send the instruction in the chat box, no files named</summary>

```text
Add a new built-in CLI command flask config that prints the loaded application's configuration as JSON, masking the values of any key containing SECRET, PASSWORD, TOKEN or KEY as "***". It must appear in flask --help, be covered by a test, and be documented alongside the other built-in commands.
```

Approve the edits and the test command, then check:

```sh
python -m pytest tests/test_cli.py -q && git diff --stat
mkdir -p /tmp/demo && printf 'from flask import Flask\napp = Flask(__name__)\napp.config["SECRET_KEY"] = "s3cret"\n' > /tmp/demo/hello.py
cd /tmp/demo && flask --app hello --help && flask --app hello config   # SECRET_KEY is "***"
```
</details>

<details>
<summary><b>C. Resilience</b>: a fake key, then automatic fallback</summary>

Undo Task A first (**Undo this request**). Then `pnpm run trueforge:add-provider examples/model-provider.task-c-invalid-key.json`, set **Forge Agent: Model** to `taskc-invalid-key/gemini-3-1-flash-lite` and **Forge Agent: Fallback Model** to `google-gemini/gemini-flash-lite-latest`, and repeat Task A. The chat shows the failure and continues on the fallback; `git status` shows no changes before you approve.
</details>

<details>
<summary><b>Troubleshooting</b></summary>

- **Port 8790 already in use:** an old TrueForge is running. `lsof -nP -iTCP:8790 -sTCP:LISTEN` shows its PID; `kill <PID>`.
- **No models to select:** export the key and run `add-provider` again.
- **Old behaviour or missing commands:** close the Extension Development Host and run `pnpm run dev` again.
- **Checks:** `pnpm run test` runs all tests; `pnpm run eval:session --last` summarises the last agent session.
</details>

## Limitations

- Small models make mistakes and free tiers hit rate limits; review and the test loop are how you catch them.
- The agent can create files but not delete or rename them. `run_command` is tested on macOS only.
- The context budget counts characters, not tokens.

More in the [detailed guide](docs/GUIDE.md) and [step notes](docs/STEP-NOTES.md).

## Credits and licence

Built from scratch; not a fork. A few editor pieces (diff preview, diff rows, sidebar layout, ripgrep search handling, edit rules) are adapted from [Cline](https://github.com/cline/cline) at commit `7a7878cb52fc33967d8b464b3e3d899beac42d4d` (Apache-2.0), and tolerant edit matching from [opencode](https://github.com/anomalyco/opencode) (MIT). Cline's agent loop and provider code are not used. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Licensed under [Apache-2.0](LICENSE).
