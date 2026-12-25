# whale-desk

A private, scheduled, versioned writing desk for an AI companion. The package includes scheduling, grants, an encrypted revision store, execution guards, read-only verification, a trusted interaction adapter, a browser UI, an Electron shell, and reference host entries.

It lives beside `whale-memory-core` in the `whale-memory` repository and is published separately. No memory integration is required.

**0.2.x architecture preview.** The default verification suite uses synthetic identities, fictional writing, and a scripted model. Autonomous cross-day continuation with a real model and production host integration remain outside the evidence claimed by this package.

Read [AUTONOMY.md](AUTONOMY.md): no-shows, `noop`, refusal, silence, changing one's mind, withdrawal, and private space are default rights. Output and reports are not the price of receiving time.

## Install and run

Node.js 22.13+ is required; Node.js 24 is recommended. The core has no third-party runtime dependencies.

```sh
npm install whale-desk
npx -y -p whale-desk whale-desk-demo
```

From the repository root, run `node packages/desk/examples/quickstart.mjs`.

The demo schedules an opportunity, enters explicitly, creates a fictional draft, returns for a revision, verifies the sealed result, and removes its temporary directory.

## Public surfaces

- High-level adapters: `createInteractiveFixture`, `openFrontFixture`
- Scheduling and grants: `Scheduler`, `createGrantRegistry`, `createEntryAuthority`
- Versioned work: `privateDesk`, `workspace`, `vault`
- Authenticated encryption: `seal` / `unseal` with AES-256-GCM
- Execution and verification: `createExecutionGuard`, `createGateway`, `createGrantExecutionGuard`, `readClosedVault`, `verifySealed`
- Synthetic drivers: `createEnvironment`, `runOpportunity`, `buildOperations`, `verify`

`createEnvironment` is a synthetic test driver, not a production identity provider. See the [runnable API example](README.md#公开-api). A production host can use `createHostEnvironment`, `createInteractiveFixture` or `Scheduler` / `privateDesk`. It must explicitly define consent, identity, key custody, storage, backup retention, and model permissions.

## Browser and Electron

From the repository root, `node packages/desk/build.mjs --check` checks the self-contained page. The `electron/` shell requires an isolated host and system Node.js 24. It binds page sessions to `webContents.id` and revokes credentials on reload, navigation or destruction. `sandbox` and `contextIsolation` default to enabled, `nodeIntegration` to disabled. The `local-entry/` directory contains the reference blank-page entry; it does not expose the bookshelf or writer.

**Using an MCP client?** Run `npx -y -p whale-desk whale-desk-mcp` for reservations, withdrawal, versioned works, and read-only verification. See [the MCP guide](mcp.md)（[中文](mcp-zh.md)）.

## Verify

```sh
cd packages/desk
npm test
npm run check
npm run test:host -- --host-app /absolute/isolated-host-app
```

The default suite needs no host application. Run the last command only with an isolated host. Optional browser, host, and Electron suites require explicit paths and isolated fixtures.

## Boundaries

- A page can invoke only allow-listed intent methods. Grants, run IDs, keys, paths, and internal operation IDs stay behind the trusted adapter.
- Trusted downstream IPC contains the content, keys, and paths needed by the private writer. Read operations return content to the adapter. These channels are not “content-free.”
- `noop` is valid. An offered slot does not require entry, output, or a report. Closing the desk leaves the reservation in place.
- Unresolved state fails closed. Verification does not replace consent or human review.
- An interruption before the first durable write can lose that write. This package is not a general-purpose OS sandbox.
- No real chats, memories, personas, drafts, backups, keys, production configuration, or private host data are included.

Licensed under [AGPL-3.0-only](LICENSE), separately from the MIT-licensed memory core in this repository. The source is in [`packages/desk`](https://github.com/firefly1office/whale-memory/tree/main/packages/desk). If you give someone a copy, changed or not, the license asks you to provide the source. If you run a changed version as a network service, the people using it must be able to get your source too. [RESPONSIBLE_USE.md](RESPONSIBLE_USE.md) sets expectations for use and does not change the license. APIs may change during 0.2.x. See [中文说明](README.md) and [架构说明](architecture-zh.md).
