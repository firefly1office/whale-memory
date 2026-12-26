# Connect your client

You can use Node.js 20 or later to run the MCP server on the same computer as your client.

Add `--profile compact` to expose detail lookup, recall, read, write and revise. With `--readonly true`, only the three lookup tools are available. Omit the option or use `--profile full` for the full set.

In the full profile, pass `dryRun: true` to `memory_seal` to preview sealing or unsealing. `sealed` is the requested state and `noop` indicates whether the operation would skip appending an event. The CLI accepts `--dry-run true` for both `seal` and `unseal`, for example `then-later seal --id <id> --dry-run true`. The actual operation checks the current state again.

For MCP 2025-03-26, stdio accepts batches after version negotiation. With stateless HTTP, include `MCP-Protocol-Version: 2025-03-26` on each batch. Notifications receive no reply.

## Stdio

Add an MCP server named `then-later`. Choose **Stdio**, enter `npx` as the command, then enter `-y` and `then-later-mcp` as two separate arguments. You can leave the working directory blank. The equivalent terminal command is `npx -y then-later-mcp`.

`then-later-mcp` is the MCP server from `then-later` under its own name, and both packages share the same version. The library was formerly called whale-memory; configurations written back then keep working, see [what changed](renamed.md).

```json
{
  "mcpServers": {
    "then-later": {
      "command": "npx",
      "args": ["-y", "then-later-mcp"]
    }
  }
}
```

Which file this goes into depends on the client (checked against each vendor's own documentation in December 2026). If the file already lists other servers, add only the `then-later` entry and keep the rest.

| Client | File | Notes |
| --- | --- | --- |
| Claude Desktop | Settings → Developer → Edit Config opens it. Windows: `%APPDATA%\Claude\claude_desktop_config.json`; macOS: `~/Library/Application Support/Claude/claude_desktop_config.json` | Quit the app completely after saving, then reopen it |
| Cursor | For every project: `~/.cursor/mcp.json`; for one project: `.cursor/mcp.json` inside it | Its documentation lists `type` as required. If the server does not connect, add `"type": "stdio",` above `"command"` |
| VS Code (Copilot) | For every project: `~/.copilot/mcp-config.json`; for one project: `.mcp.json` in the project root | Add `"type": "stdio",` and `"tools": ["*"],`. The older `.vscode/mcp.json` uses `servers` as its top-level key, so this block cannot be pasted there as is |

`~` is your home folder; on Windows that is `%USERPROFILE%`.

If your Windows client cannot launch `npx`, use `cmd` with the arguments `/c`, `npx`, `-y`, `then-later-mcp`. Once connected, look for `memory_read` in the tool list.

Tool arguments are checked against the types in the tool list. A wrong type or a misspelled field name returns an error that names the accepted fields, instead of being read as something else. Over MCP, `memory_read` treats both `null` and `{"limit":null}` as omitted arguments. The local HTTP endpoint for `memory_read` returns 400 for both. Over MCP, `memory_search` still returns `SEARCH_ARG_INVALID` for `{"query":"harbor","limit":null}`.

When the same tool fails repeatedly with the same arguments, the third and subsequent error responses include the count in `repeatFailures`. Use the error message to adjust the arguments or stop retrying.

### Using a source archive

Use `node` as the command and supply one argument, the full path to `packages/core/bin/mcp.mjs` inside the extracted folder. You can leave the working directory blank. In JSON, double each backslash, for example `"D:\\apps\\then-later\\packages\\core\\bin\\mcp.mjs"`.

## Data location

Keep your data **outside the program folder** so you can replace the program at upgrade time. New installations create `~/.then-later/data` (`%USERPROFILE%\.then-later\data` on Windows). If the working directory already contains `data/plugin-data/`, the server continues using that `data` directory. If you used the default directory before the rename, that one stays in use.

You can set `THEN_LATER_DATA_DIR` or append `--data` and the absolute path to your data root as separate arguments. This is the directory containing `plugin-data`. The command-line setting takes precedence. The startup log on stderr shows the resolved path. To move existing memories, stop the server, copy the entire data root, then change the configuration and reconnect.

## Streamable HTTP

Run `npx -y then-later-mcp --http 7777` and keep it running. Select **Streamable HTTP**, enter `http://127.0.0.1:7777/mcp`, and copy the `Authorization: Bearer …` header from the startup log. The service accepts loopback addresses only. You can also specify `--http 127.0.0.1:7777`.

You can supply a token file with `--token-file <path>` or set `THEN_LATER_MCP_TOKEN`. The file takes precedence. With neither option, the server generates and reuses a token in `mcp-token` next to the data directory (by default `~/.then-later/mcp-token`). If the client cannot set headers, you can append `?token=<URL-encoded-token>` as a fallback. Treat that URL as a password because client history and logs may retain it.

## Local model routing

To enable `memory_recall_local` in the full profile, set `THEN_LATER_LOCAL_RECALL_PORT` to your llama.cpp `llama-server` port or router port. Set `THEN_LATER_LOCAL_RECALL_MODEL` to the model alias if the router needs one. Each chat request then includes that alias. Set `THEN_LATER_LOCAL_RECALL_TOKEN` if the inference service requires a bearer token. You can use llama-swap or the built-in `llama-server` router. It must forward `grammar`, `logprobs` and structured JSON output settings to `llama-server`. For stdio, set the variables in the client and reconnect. For HTTP, set them in the terminal before starting the server. The model token is separate from `THEN_LATER_MCP_TOKEN`. It is sent only to the configured model port.

## Searching by meaning

`memory_search` matches wording only. If this machine runs an embedding service that speaks `/v1/embeddings` (Ollama, llama-server and the like; only `127.0.0.1` is contacted), set `THEN_LATER_EMBED_PORT` and `THEN_LATER_EMBED_MODEL`, for example `11434` and `bge-m3`, and wording and meaning each count for half of the ranking (0.48+). Set both; with only one, search stays on wording and the startup log says so. `memory_recall_dual` reads the same two variables, so **if you already set them for it, `memory_search` starts using them after the upgrade**.

- It writes one more file, `meaning-vectors.v1.jsonl`, to the memory directory: about 17 MB for 10,000 short records with bge-m3. It holds no text, but it gives away the gist, so guard it like the records themselves.
- The text of every record that is not sealed, from every conversation, is sent to that service. If it forwards to an outside one, you are sending all of that out. If you turned on Node's `NODE_USE_ENV_PROXY` and have a proxy set, list `127.0.0.1` in `NO_PROXY`; otherwise the text goes through the proxy first.
- If you want neither, leave the variables unset.
- Before a search, missing passages this search can see are filled in, up to 32 of them, waiting 2 seconds at most; the rest, including other conversations, follow in the background. If you seal a record later, its lines are removed the next time passages are filled in, which does not happen with `--readonly true` or while the service is off. The first pass covers the whole store, and until it is done searches go by wording; if you quit halfway, the next start continues from there.
- A passage the service finds too long is cut in half and tried again, down to 200 characters, so its vector covers only the beginning. It is computed again once the service accepts more.
- If the service does not answer within 2 seconds, or returns vectors that cannot be used, that search goes by wording, and the service is not asked again for a minute.
- With `--readonly true` nothing is filled in or written; vectors that are already there are still used.
- If two programs share one memory directory, spell the model name exactly the same in both. With `bge-m3` in one and `bge-m3:latest` in the other, each clears the other's vectors and computes the whole store again on every search.
- Ollama unloads a model after five idle minutes by default, and loading it again can take longer than 2 seconds. If you search only now and then, set `OLLAMA_KEEP_ALIVE` to something longer.

The result gains `vectors`: `{ used: true }`, or `{ used: false, reason }`. The reasons are `missing` (`missing` also says how many passages have no vector yet; if that number never drops, the service cannot handle those passages, and search stays on wording), `language` (the model does not know the language of the question; any Chinese character makes it Chinese, everything else counts as English), `service` (no answer in time, or unusable vectors), `model` (the stored vectors come from another model; they are recomputed at the next search, or by a server that may write if this one is read-only) and `no-hit` (no word matched, so `status` is `none`).

Tested with bge-m3, the one we recommend. multilingual-e5-small finds more in both Chinese and English when each record is one event; for conversations stored line by line it does not help. Do not use an English-only model on Chinese memories. Nothing else has been tried. The first time you use a model, it is tested on ten pairs of short sentences per language that mean the same thing; questions in a language it does not know are ranked by wording alone. This only catches models that do not know the language at all; it was tried with bge-m3, multilingual-e5-small and all-MiniLM.
