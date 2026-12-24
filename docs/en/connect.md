# Connect your client

You can use Node.js 20 or later to run the MCP server on the same computer as your client.

Add `--profile compact` to expose detail lookup, recall, read, write and revise. With `--readonly true`, only the three lookup tools are available. Omit the option or use `--profile full` for the full set.

In the full profile, pass `dryRun: true` to `memory_seal` to preview sealing or unsealing. `sealed` is the requested state and `noop` indicates whether the operation would skip appending an event. The CLI accepts `--dry-run true` for both `seal` and `unseal`, for example `whale-memory seal --id <id> --dry-run true`. The actual operation checks the current state again.

For MCP 2025-03-26, stdio accepts batches after version negotiation. With stateless HTTP, include `MCP-Protocol-Version: 2025-03-26` on each batch. Notifications receive no reply.

## Stdio

Add an MCP server named `whale-memory`. Choose **Stdio**, enter `npx` as the command, then enter `-y` and `whale-memory-mcp` as two separate arguments. You can leave the working directory blank. The equivalent terminal command is `npx -y whale-memory-mcp`.

`whale-memory-mcp` is the MCP server from `whale-memory-core` under its own name, and both packages share the same version. Existing configurations that use `whale-memory-core` keep working.

```json
{
  "mcpServers": {
    "whale-memory": {
      "command": "npx",
      "args": ["-y", "whale-memory-mcp"]
    }
  }
}
```

If your Windows client cannot launch `npx`, use `cmd` with the arguments `/c`, `npx`, `-y`, `whale-memory-mcp`. Once connected, look for `memory_read` in the tool list.

Tool arguments are checked against the types in the tool list. A wrong type or a misspelled field name returns an error that names the accepted fields, instead of being read as something else. Over MCP, `memory_read` treats both `null` and `{"limit":null}` as omitted arguments. The local HTTP endpoint for `memory_read` returns 400 for both. Over MCP, `memory_search` still returns `SEARCH_ARG_INVALID` for `{"query":"harbor","limit":null}`.

When the same tool fails repeatedly with the same arguments, the third and subsequent error responses include the count in `repeatFailures`. Use the error message to adjust the arguments or stop retrying.

### Using a source archive

Use `node` as the command and supply one argument, the full path to `packages/core/bin/whale-memory-mcp.mjs` inside the extracted folder. You can leave the working directory blank. In JSON, double each backslash, for example `"D:\\apps\\whale-memory\\packages\\core\\bin\\whale-memory-mcp.mjs"`.

## Data location

Keep your data **outside the program folder** so you can replace the program at upgrade time. New installations create `~/.whale-memory/data` (`%USERPROFILE%\.whale-memory\data` on Windows). If the working directory already contains `data/plugin-data/`, the server continues using that `data` directory.

You can set `WHALE_DATA_DIR` or append `--data` and the absolute path to your data root as separate arguments. This is the directory containing `plugin-data`. The command-line setting takes precedence. The startup log on stderr shows the resolved path. To move existing memories, stop the server, copy the entire data root, then change the configuration and reconnect.

## Streamable HTTP

Run `npx -y whale-memory-mcp --http 7777` and keep it running. Select **Streamable HTTP**, enter `http://127.0.0.1:7777/mcp`, and copy the `Authorization: Bearer …` header from the startup log. The service accepts loopback addresses only. You can also specify `--http 127.0.0.1:7777`.

You can supply a token file with `--token-file <path>` or set `WHALE_MCP_TOKEN`. The file takes precedence. With neither option, the server generates and reuses a token in `mcp-token` next to the data directory (by default `~/.whale-memory/mcp-token`). If the client cannot set headers, you can append `?token=<URL-encoded-token>` as a fallback. Treat that URL as a password because client history and logs may retain it.

## Local model routing

To enable `memory_recall_local` in the full profile, set `WHALE_LOCAL_RECALL_PORT` to your llama.cpp `llama-server` port or router port. Set `WHALE_LOCAL_RECALL_MODEL` to the model alias if the router needs one. Each chat request then includes that alias. Set `WHALE_LOCAL_RECALL_TOKEN` if the inference service requires a bearer token. You can use llama-swap or the built-in `llama-server` router. It must forward `grammar`, `logprobs` and structured JSON output settings to `llama-server`. For stdio, set the variables in the client and reconnect. For HTTP, set them in the terminal before starting the server. The model token is separate from `WHALE_MCP_TOKEN`. It is sent only to the configured model port.
