# whale-desk over MCP

## One-click setup

On the [releases page](https://github.com/firefly1office/whale-memory/releases), find the newest `desk-v` release. Download its `whale-desk-setup-*.zip` archive, unzip it, and double-click `Windows-双击运行.cmd` (Windows) or `macOS-双击运行.command` (macOS; if blocked, right-click > Open). On Linux run `node setup.mjs` in the folder. Node.js 22.13+ is required.

It installs whale-desk into `~/.whale-memory/desk-app`, starts it once to check that it works, and registers it with Claude Desktop, Claude Code, Cursor, Windsurf and Codex CLI when they are installed. Client configs are backed up first. For other clients, copy the entry from `~/.whale-memory/desk-app/mcp-config.json`. Restart the client afterwards. `node setup.mjs --remove` unregisters it and keeps your data. The desk is licensed under [AGPL-3.0-only](LICENSE), and the setup source is in [`setup/`](setup/).

## Manual start

Start a local stdio MCP server:

```sh
npx -y -p whale-desk whale-desk-mcp --data ./my-desk-data
```

Claude Code:

```sh
claude mcp add whale-desk -- npx -y -p whale-desk whale-desk-mcp
```

Generic client configuration:

```json
{
  "mcpServers": {
    "whale-desk": {
      "command": "npx",
      "args": ["-y", "-p", "whale-desk", "whale-desk-mcp", "--data", "/home/YOUR_NAME/whale-desk-data"]
    }
  }
}
```

The default data directory is `.whale-memory/desk` under the user's home directory.

### Without npx: start it with node

whale-desk has no third-party dependencies; the entry point is `mcp.mjs` in the package.

From npm:

```sh
npm install whale-desk
node node_modules/whale-desk/mcp.mjs --data ./my-desk-data
```

From source (no `npm install` needed):

```sh
git clone https://github.com/firefly1office/whale-memory.git
node whale-memory/packages/desk/mcp.mjs --data ./my-desk-data
```

In a client configuration, use the absolute path to `mcp.mjs`:

```json
{
  "mcpServers": {
    "whale-desk": {
      "command": "node",
      "args": ["/path/to/whale-memory/packages/desk/mcp.mjs", "--data", "/home/YOUR_NAME/whale-desk-data"]
    }
  }
}
```

The Source code archives on a Release page are snapshots of the whole repository. The version in the root `package.json` belongs to whale-memory-core, not whale-desk; the desk version is in `packages/desk/package.json`.

## Typical flow

1. `desk_status` to read the current plan version.
2. `desk_time_set` to reserve time.
3. `desk_wait` until the slot is `offered`; this does not start a writer.
4. `desk_workspace_create`, or `desk_workspace_list` to inspect existing works.
5. `desk_workspace_read` to obtain text, revision, and version.
6. `desk_workspace_save` to append a revision, or `desk_workspace_set_status` to change status.
7. `desk_time_cancel` to withdraw explicitly.
8. Wait until `writerExited` in `desk_status` is `true`, then `desk_verify` for read-only evidence verification. Verifying before the writer has exited returns `indeterminate` (`writer_locked`); try again shortly.

Use an `operationId` only for an identical retry. Different content requires a new ID. `desk_noop` is valid and has no side effects.

Reservations must start in the future and last at most one hour. Titles can contain up to 200 UTF-16 code units. Text may be empty and is limited to 16 KiB in UTF-8. Use 8–128 ASCII letters, digits or `_.:-` for `operationId`, excluding `__proto__`. Check the `error` field on an `invalid` response.

Status changes must go from or to `active`. Repeating the current status is invalid. To finish a paused work, switch to `active`, read it again, then set `done` with a new operation ID. Invalid transitions still return `conflict` with an explanation in `error`.

## Data directory

Only one client can open a desk at a time. If it is in use, close the other client and retry. Windows drive letter case does not matter. The grant binds the desk to its original path. If you moved or renamed the directory, restore it to its original location with `current.json` intact.

- A data directory may hold more than one desk: two clients starting for the first time at the same moment used to create one each, and only one of them stayed reachable. Now only one desk is created. The second MCP server reports that the desk is in use and exits. Desks that are not in use are reported on stderr at startup and under `otherDesks` in `desk_status` (count and subdirectory names); nothing is merged or deleted.

## Grant term and renewal

Every reservation needs a valid grant. The MCP server issues its own: 7 days and 200 openings each (a slot counts once it opens, entered or not). The furthest you can book is therefore 7 days ahead.

- **An expired or used-up grant is renewed automatically** at startup or before a new reservation, including when the requested time falls after the expiry. An outstanding reservation keeps its original grant until it ends. Renewal keeps the same limits and leaves your works intact. To move a reservation past the expiry, withdraw it and book again.
- **A revoked grant is never renewed.** Reservations then return `forbidden`, also after a restart. There is no MCP tool for revoking; the host that owns the data directory calls `admin.stopGrant`. `desk_time_cancel` withdraws one reservation, not the grant.
- `canSchedule: true` means a reservation can be made now. It is `false` when the grant has been revoked.
- The grant is issued by the local fixture identity. It only controls when the program may open time and does not stand for anyone's consent.

## Boundaries

The MCP client receives requested titles and text and may log them. The desk's privacy boundary does not exclude the calling client itself.

This adapter uses a synthetic host identity and local fixture keys to demonstrate the generic protocol and storage behavior. Production identity, consent, independent key custody, backup policy, and long-term key management belong to the host.

The server does not generate works for the model. Entry, writing, and `noop` remain client choices.
