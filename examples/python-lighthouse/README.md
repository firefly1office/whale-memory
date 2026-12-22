# Python lighthouse example

The lighthouse-keeper story demonstrates how a later reflection can be appended
without overwriting the original thought. It uses the existing Python CLI adapter,
with no third-party Python packages or running server.

Requirements: Node.js 20+ and Python 3.8+.

From the repository root:

```sh
python examples/python-lighthouse/demo.py
```

The example writes the fictional experience, saves the timestamp returned by the
CLI, waits a little over one second, and appends the second thought. The current
view prints both thoughts. The earlier view, using the original ISO timestamp as
`as_of`, prints only the first thought. Assertions verify that the original
experience and thought have not changed and the later note is absent in the
historical view. The temporary data directory is cleaned up automatically.

See [the Python adapter guide](../../adapters/README.md)
for more about the client.
