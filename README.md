# tchain — ThoughtChain Decision Workbench

Local-first, AI-native recursive decision & thought-chain workbench.

## Packages

- `packages/core`: Pure functions, zero IO (`schema`, `derive`, `validate`, `canonicalize`, `apply`, `diff`, `focus`, `compileContext`).
- `packages/server`: CLI (`tchain`), storage layer, and (Phase 1+) local HTTP/SSE workbench server & MCP stdio server.
- `packages/web`: React + React Flow + ELK.js desktop workbench (Phase 1).
- `fixtures/`: Reference `.tgraph.json` test fixtures (including 0 号样板 `announcement-pipeline.tgraph.json`).

## Phase 0 Quick Start

```bash
pnpm install
pnpm build
pnpm test

# Run CLI against a workspace
pnpm --filter tchain exec node dist/cli.js init <dir>
pnpm --filter tchain exec node dist/cli.js validate [graph]
pnpm --filter tchain exec node dist/cli.js fmt [graph]
pnpm --filter tchain exec node dist/cli.js context <graph> --node <id>
```

## Shared Web + MCP service

### Development, preview and release

Run these commands from the repository root:

```powershell
# Source frontend with Vite hot reload; workspace service port is discovered automatically.
pnpm dev "C:/your/workspace" --port 4377

# Build everything, then serve packages/web/dist explicitly.
pnpm preview "C:/your/workspace" --port 4377

# Build and validate the self-contained CLI release, including dist/web.
pnpm build

# Use the bundled frontend (no dependency on the repository's web package).
node packages/server/dist/cli.js serve "C:/your/workspace" --port 4377

# Explicitly choose a previously built frontend.
node packages/server/dist/cli.js serve "C:/your/workspace" --web-dist packages/web/dist
```

`dev` serves the React source from Vite at the printed loopback URL and proxies
API/SSE requests to the selected workspace's actual backend port. It can reuse
an existing workspace service; exiting dev does not stop a reused service.
The backend is compiled at startup; backend code changes require restarting dev.
Running `pnpm --filter @tchain/web dev` alone requires `TCHAIN_BACKEND_URL`.

`preview` explicitly selects the web build. If that workspace already runs with
a different frontend directory, it fails with an explanation; stop that workspace
service before switching modes. Changing the port does not bypass workspace reuse.

The server's default frontend source is exclusively the bundled `dist/web`;
it never silently falls back to a sibling web build. CLI startup and `/api/health`
report `webAssets.directory`, `source`, and `buildId` (an entry HTML content hash).
Health reads the current entry identity so frontend updates are visible without
restarting the backend. Older running backends need a one-time restart for these
new diagnostics and `--web-dist` support.

Server compilation and release packaging are separate steps. A server-only build
does not produce a complete UI release; use root `pnpm build`, which builds core,
web and server, validates the web entry's assets and build metadata, then copies
the frontend into the release. Frontend-only builds do not update an already
packaged release. Backend compilation preserves existing web assets, and packaging
retains older hashed assets for open tabs and publishes the new HTML entry last.
Use a clean checkout for a release containing only the current asset set.
HTML is served with `Cache-Control: no-store`; missing assets
return 404 rather than the SPA entry.

Opening a graph defaults to collapsing completed, parked, and discarded containers
in all three views, including containers whose child statuses roll up to `done`,
`parked`, or `discarded`. The summary card stays visible when the view's status
filters allow it; leaf nodes stay visible under the same filters. Expand a card individually to
inspect its children. Manual expansion is retained when switching views during
the current graph session. Report view also keeps its usual detail-container
collapse defaults.

The top-bar button toggles between **全部展开** and **全部折叠** based on the
current state. Expand all expands every container in the current view,
returns from a drilled subgraph to the whole graph, reveals parked/discarded
branches, disables focus hiding, and fits the canvas. Other views keep their
own collapse state. Collapse all collapses every container (including nested
containers), hides parked/discarded branches as capsules, returns to the whole
graph, and fits the canvas. Partial expansion, drilling, or hiding branches makes
the button offer expand all again. Report view retains its node-type filtering rules.

### Multi-graph linking & URL navigation

A workspace can hold multiple independent `*.tgraph.json` files under `.thoughtchain/graphs/`.
Any node can optionally declare `linkedGraph: { graphId, nodeId?, label? }` to act as a portal
to another graph in the same workspace (see [docs/features/multi-graph.md](docs/features/multi-graph.md)):

- **Live read-only progress**: Parent cards display the target graph's effective leaf completion
  (`done / (leafTotal - discarded)`) and live status counts via SSE without overwriting the parent
  node's explicit `status`. Mild divergence hints and an explicit one-click sync action are shown
  in the Inspector (draft/divergence hints are hidden in Report view).
- **Low-friction jump & return**: Click the portal strip (or double-click a linked leaf node; linked
  containers keep double-click for container drill-down) to jump directly into the target graph and
  optional anchor `nodeId`. The top bar keeps a cross-graph return pill (`Alt + Left`) and preserves
  the active view mode across jumps.
- **URL & history sync**: The address bar syncs `?graph=<id>[&node=<nodeId>][&drill=<drillRoot>][&view=workspace|focus|report]`,
  supporting refresh restore and browser back/forward navigation.
- **AI / MCP discovery**: `list_graphs` includes `derivedStatus` and `lastUpdatedAt`,
  `get_graph_overview` exposes `linkedGraph`, and `get_node_context` adds follow-up hints for linked subgraphs.

```powershell
node C:/aProject/tchain/packages/server/dist/cli.js serve "C:/your/workspace" --port 4377
```

`serve` starts the Web workbench and a Streamable HTTP MCP endpoint at
`http://127.0.0.1:4377/mcp` in the **same process**. The output includes the actual
port, browser URL, MCP URL, PID, and `reused` flag. Repeating `serve`
for the same canonical directory verifies the existing service's identity and
returns its address, even when a different port was requested. The second
command exits without stopping the original service. Concurrent starts are
serialized with a workspace startup lock; dead process records are replaced.
A live but unhealthy service causes an error instead of starting a duplicate.

Each workspace has its own service. Point Codex, Cursor, and other clients at
the same workspace URL to share it. Tool calls are stateless and isolated per
request; connecting, refreshing, and disconnecting clients do not start more
service processes. The five tools and Patch review workflow are identical to
stdio. A parent workspace does not recursively include child workspaces.

Runtime files (`server.json`, `.server-start.lock/`) are ignored by Git. For
predictable URLs, restart with the same `--port` and use the actual port
printed at startup if it was occupied.

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.tchain_project]
url = "http://127.0.0.1:4377/mcp"
```

Cursor (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "tchain_project": {
      "url": "http://127.0.0.1:4377/mcp"
    }
  }
}
```

Reload MCP connections after changing client configuration. Start the workspace
service before connecting; URL configurations do not launch it automatically.
Servers started by older versions lack the instance record and HTTP MCP endpoint;
stop those servers once before migrating to this version.

### Optional stdio compatibility

`tchain mcp <workspace>` still starts a private stdio subprocess for temporary
use and clients requiring stdio. The transport is selected explicitly by client
configuration: `command`/`args` selects stdio, while `url` selects HTTP. Retaining
the CLI command does not make a client choose it automatically. Configure only
the HTTP entry for each workspace in normal use; configuring both transports
exposes duplicate tool sets and launches additional stdio subprocesses.
