# ChatLocal

**Your AI. Your computer. Your control.**

ChatLocal is a planned lightweight, independently maintained macOS bridge that lets approved cloud AI clients use your local workspace through MCP: read, edit, search, create files, run local commands when authorized, and manage jobs.

**Status: development alpha.** Authenticated MCP supports bounded text reads, listings, search, and hash-checked edits in an approved workspace. The Tailscale Funnel configuration has local HTTP test coverage. Live ChatGPT validation and the native app are pending. The original Easy MCP reference contains a known OAuth authorization flaw and is preserved for historical inspection only.

The ready-to-run Apple Silicon development candidate, local validation and rebuild procedure are documented in [Mac candidate](docs/OWNER_CANDIDATE.md).

## Start here (Codex or any implementation agent)

1. Read [AGENTS.md](AGENTS.md) and [Product specification](docs/PRODUCT_SPEC.md).
2. Read [Architecture](docs/ARCHITECTURE.md), [Security](SECURITY.md), and [MCP interoperability](docs/MCP_INTEROP.md) before writing network-facing code.
3. Follow [Feature parity](docs/FEATURE_PARITY.md), [Implementation plan](docs/IMPLEMENTATION_PLAN.md), and [Acceptance criteria](docs/ACCEPTANCE_CRITERIA.md).
4. Use [UX and operations](docs/UX_OPERATIONS.md), [Reliability](docs/RELIABILITY.md), [Test plan](docs/TEST_PLAN.md), and [Upstream maintenance](docs/UPSTREAM_SYNC.md).
5. Record implementation decisions and measured evidence in [Delivery status](docs/DELIVERY_STATUS.md). See [Sources and baseline](docs/REFERENCES.md).

The owner wants ChatGPT as the verified v1 client, with a standards-based path for other cloud clients to access authorized local files from anywhere, with optional native command execution, a stable endpoint, menu-bar controls, straightforward setup, low idle resource use, explicit local approval and no hidden developer access. Docker/Electron are not required. No proprietary protocol or AI subscription bypass.

## Development checks

Use the Node version in `.nvmrc`. Run `npm ci --ignore-scripts`, `npm test` and `npm run benchmark`. The harness binds an ephemeral IPv4 loopback port and reads a fixture created for each run. Run `npm run benchmark:daemon` for five standalone daemon starts and ten minutes of idle RSS/CPU samples in Off mode. After `npm run build:native`, run `npm run benchmark:daemon -- 600 10 review` to measure an idle daemon with a synthetic OAuth grant and verified MCP reads before and after the idle interval.

Run `npm run benchmark:daemon -- 90 5 load` for a paced loopback workload of up to four concurrent authenticated reads every 250 ms. The report includes verified read counts, read latency, and daemon RSS and CPU samples.

Add a final argument for idle recovery seconds, such as `npm run benchmark:daemon -- 30 3 load 15`, to see daemon RSS and JavaScript heap after traffic stops.

On a macOS host that permits `sandbox-exec`, run `sh scripts/check-loopback-network.sh` after building the native helper. It verifies the synthetic approval demo while the OS denies non-loopback networking.

After `npm run build:native`, run `node scripts/check-apfs-workspace.mjs` on a Mac that permits disk-image mounting. The check mounts a disposable APFS image, verifies denial of writes staged on a different volume, and checks that the approved workspace handle refuses a replacement folder after detach.

## Try the loopback demo

With Apple Command Line Tools and the Node version in `.nvmrc`, run `npm ci --ignore-scripts`, then `npm run alpha:demo`. Type `approve` when prompted. The demo uses local OAuth and MCP to read a disposable fixture, reject a stale edit, create a nested file from a preview, commit an edit, and search both files. It verifies the one-time local approval for the fixed `printf chatlocal-m1` command, runs it, revokes the grant, and cleans up. Press Enter to test denial. It uses loopback and needs no account, public URL, or real files.

## Run the local alpha

Use an Apple Silicon Mac with Apple Command Line Tools and the Node version in `.nvmrc`. Run `npm ci --ignore-scripts` and `npm run build:native`. Prepare a disposable workspace and a separate state directory on the same volume. Use a state directory you own with mode `0700` and no extended ACL. Its canonical parent directories must be owned by you or root, with no extended ACL. Shared writable parents such as macOS `/tmp` require the sticky bit. Put a mode `0600` JSON file with one locally registered OAuth client in that directory. To register multiple clients, use a JSON array of up to eight registration objects with unique IDs. Use synthetic credentials and an exact HTTPS redirect URI from your test client. Registration supports `client_id`, `redirect_uris`, optional `client_name`, and `token_endpoint_auth_method` (`none`, `client_secret_basic`, or `client_secret_post`). Confidential clients also supply `client_secret`. OAuth does not fetch remote client metadata or key sets.

Run `npm run alpha -- STATE_DIR WORKSPACE STATE_DIR/client.json`. The default listener is `127.0.0.1:47382`. Use the same port and state directory on restart to retain grant bindings. Use `quit` or Ctrl-C to pause access and stop the service. The alpha can recover its stale control socket after an interrupted exit. The service always starts off.

Use `workspace ABSOLUTE_PATH` to select and remember a folder. Selection pauses MCP and clears pending pairing approvals. Run `workspace` on its own to see the private path and whether the original directory is available. Pass `--remembered-workspace` in place of `WORKSPACE` on the next launch. The daemon restores the selection only when the same directory is present. An explicit `WORKSPACE` on launch applies to that run. Use `workspace --clear` to forget the selection and pause access. Use `revoke GRANT` to revoke a grant.

Enable Review or Edit and approve a grant scoped to the selected folder. Open the pairing request in a browser. Use `pairings` locally to verify its request ID, registered client, redirect origin, scope, and expiry. Use `approve REQUEST CODE` or `deny REQUEST CODE` with the matching code, then continue in the browser. Use `diagnostics` to preview a shareable local report. `activity` shows local client IDs, operation names, outcomes, and timestamps. It keeps up to 1,000 events for seven days. `clear-activity` clears that history. Run `npm test` for a synthetic flow that needs no real account or redirect server.

On startup, older alpha grants missing the original client ID or exact callback digest are revoked with their token families. Those clients need a new local approval. Grants with a complete binding remain stored. OAuth clients can revoke their own access or refresh tokens through the endpoint advertised in issuer metadata. Revocation closes the corresponding grant family and cancels its in-flight MCP work. Pair again to restore access.

### Prepare the Funnel connection locally

Use a fresh private state directory and a disposable workspace. Supply the canonical HTTPS origin without a trailing slash or path. For example, the local launch command has this form:

```sh
npm run alpha -- STATE_DIR WORKSPACE STATE_DIR/client.json 47382 https://machine.example.ts.net
```

The daemon starts Off and listens on `127.0.0.1:47382`. Its canonical MCP resource is the configured origin plus `/mcp`. The origin is pinned in the state database. Keep the same origin, local port, client registration, workspace, and database when restarting. The private console uses a separate Unix socket.

For the hosted trial, use ChatGPT's OAuth authentication setting with a preregistered client. Copy the exact redirect URI from the ChatGPT connection's management page into the local registration. OpenAI documents `https://chatgpt.com/connector_platform_oauth_redirect` for eligible issuers. Enter any client secret directly in ChatGPT and keep its local copy only in the owner-private registration file. [ChatGPT OAuth and callbacks](https://developers.openai.com/plugins/build/auth) · [Custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server)

`status` reports daemon readiness, local authorization, and the latest tool outcome since start. `tunnel-status` checks the local Tailscale backend and whether Funnel has the exact HTTPS origin and root proxy target. Public reachability needs a separate check from outside the tailnet. ChatGPT validation needs an actual call through the existing connector and a matching local activity entry.

Public activation requires the pre-exposure security review and explicit owner approval of the actual URL, disposable folder, Review permissions, and stop procedure. The controlled test uses a foreground Funnel on port 443 targeting only `http://127.0.0.1:47382`. At the end, enter `mode off` in ChatLocal, press Ctrl-C in the foreground Funnel terminal, then use `tailscale funnel status` to verify the test route is gone. If the specific mapping remains, turn it off with `tailscale funnel --https=443 --set-path=/ http://127.0.0.1:47382 off`. Enter `quit` in ChatLocal to close the daemon and its control socket. [Funnel CLI and shutdown](https://tailscale.com/docs/reference/tailscale-cli/funnel)

The initial Review grant has a read-only capability ceiling. For the write and command trials, use the same connector and explicitly authorize a new Edit grant through its OAuth flow. Use the existing timed Run and exact local command approval. Keep jobs and public fetch off. If the existing connector cannot reauthorize, record the failure with that connector intact.

### Local operation details

To run a foreground command in the disposable local alpha workspace, use `grants` and then `mode run GRANT` for a locally approved Edit grant. The window lasts up to 15 minutes. An eligible client can call `request_approval` with `tool: "execute_command"`, the command, and an optional `timeout_ms`. Use `command-approvals` to inspect the command, working directory, and timeout. Use `command-approve REQUEST` or `command-deny REQUEST` to decide locally. After `approval_status` shows approval, call `execute_command` with the same command and timeout and the request ID as `approval_id`. Each approval is usable once. The tool runs with your macOS account permissions and can access files outside the workspace and the network. Switching modes or revoking the grant clears approvals and cancels tracked foreground work. Completed effects can persist, and detached processes can survive.

In Run, use `jobs-on` to opt into background jobs for that window. Request and consume a separate approval with `tool: "start_job"`. `start_job` returns a job ID. Pass `next_cursor` from `job_status` as `cursor` to read later output. Use `list_jobs` to check whether a job started if the launch response is interrupted. `stop_job` requests cancellation and can return `stopping` while cleanup runs. The owner can use `jobs`, `job-stop JOB`, and `jobs-off` locally. Jobs can outlast their MCP request. The Run window, grant revocation, mode changes, and daemon shutdown bound their lifetime. New Run windows start with jobs off.

Public fetch starts off. Use `fetch-on GRANT` to enable `fetch_url` for one approved grant and `fetch-off` to disable it and cancel an active fetch. The tool reads up to 256 KiB of UTF‑8 text over public HTTPS on port 443. The daemon allows one fetch at a time, rechecks redirects, and rejects private and local destinations. Mode changes, workspace changes, revocation, and restart clear permission.

Reads, listings, metadata, and search accept nested relative paths. Filenames support Unicode letters, marks, and numbers, with spaces and common punctuation. Control characters and protected names remain excluded. The policy reserves recognized Chromium and Firefox login, cookie, and session store names and their database sidecars, including inside approved folders. Read hashes cover original bytes, including any BOM. Byte offsets refer to the raw file. Results omit the BOM from displayed text and reject ranges that split encoded characters. A write-capable grant in Edit mode can create files in existing directories or replace an eligible existing file with text using `expected_sha256`. The workspace and private staging must be on the same volume. The app uses exclusive creation and publishes replacements atomically. Run mode pauses file publication while allowing approved commands and edit previews. Call `get_security_status` for effective permissions, approval requirements, access expiry, and the opaque workspace ID.

Replacement preserves normal read/write mode bits and group. It declines executable files, read-only files, extended ACLs, file flags, hard links, and extended attributes Apple does not manage as provenance. Keep editors and sync clients from writing the same destination during publication when lost updates matter. ChatLocal serializes its writes, but other local writers can bypass that lock. [Write concurrency and recovery](docs/adr/0004-practical-workspace-writes.md)

Use `get_file_info` with `path: "."` for metadata on the approved workspace root. Metadata includes `created` and `modified` as Unix seconds. For an approved regular file up to 256 KiB, `include_sha256: true` adds a hash of the original bytes, including for binary files. Omit the flag for directories or larger files.

`read_files` returns a result for each requested path in input order. If an item would exceed the batch's 128 KiB structured result budget, that item returns `LIMIT_EXCEEDED` and smaller items can still fit. Use `read_file` with a byte or line range for an individual item that does not fit the batch. Files larger than 256 KiB return `LIMIT_EXCEEDED` even when requesting a range. `get_file_info` can report their size.

`read_file` and `read_files` also accept a leading `./` or an absolute path that starts with the canonical workspace directory. ChatLocal strips that prefix and applies the same relative path checks. Use relative paths for other file tools.

To write text that begins with a literal `U+FEFF`, set `bom: true`. The file then has a separate encoding marker and the literal first character survives a read. An edit preview for an unmarked file rejects a change that would introduce an ambiguous leading `U+FEFF`.

For `list_directory` or `search_files`, pass `next_offset` back as `offset` to continue the same query. A result with `truncated: true` can be incomplete even when `next_offset` is null. Listings paginate the entries collected within the 1,024-entry native scan cap. Directory search marks results truncated when it encounters an eligible file larger than 256 KiB. Searching such a file directly returns `LIMIT_EXCEEDED`.

Line ranges and search recognize LF, CRLF, and CR. For an edit preview, obtain `sha256` from `read_file` and call `edit_file` with `path`, `expected_sha256`, `old_text`, `new_text`, and `preview: true`. Supply the exact original text, including its line endings. In files that consistently use CRLF, the preview converts bare LF in `new_text` to CRLF. In CR-only files, it converts LF and CRLF in `new_text` to CR. A stale hash returns `VERSION_CONFLICT`. Omit `preview` or set it to false to commit in Edit mode. For a new copy, pass the preview text, encoding, and BOM to `write_file` with a new path.

If a write returns `OUTCOME_UNKNOWN` or the connection drops before a result arrives, check the destination and its SHA-256 before deciding whether to retry. For a batch, check each unconfirmed destination separately.

When a batch reaches its work deadline, its response preserves completed results in input order. `OPERATION_TIMEOUT` marks an interrupted item whose write did not publish. `NOT_ATTEMPTED` marks items skipped after the deadline.

The alpha binds only to loopback. Keep it there until the security gates pass.

### OAuth state recovery

If a refresh response is lost, the client may be left with a refresh token that ChatLocal already rotated. Reusing that token revokes the grant. Pair again and approve the new request locally to recover access on the same loopback URL.

If startup reports that the OAuth database could not be verified, keep the original state directory for recovery. To start fresh while keeping the same loopback URL, create a separate directory with mode `0700`. Place the trusted client registration there as a mode `0600` file. Leave the old OAuth database and its sidecar files in the original directory.

Start the alpha with the new state directory, the workspace you want to share, the registration in the new directory, and the original port. It starts Off. When you enable Review or Edit, pair again and approve the new request locally. The new state starts without the old grants, remembered workspace, or activity history. Keep using the new directory for future launches. A repaired old database can still hold its original grants.

## Provenance

Forked from mrkaylabs/easy-mcp, MIT licensed. Original source at commit 2c94bed8be2594b0759e9bee04b62b205c564fe4 is preserved verbatim as inert text under [reference/easy-mcp-v2.3.1](reference/easy-mcp-v2.3.1/README.md) and in Git history. License and attribution are retained. ChatLocal has separate application identity and storage; the GitHub repository slug may still be easy-mcp until the owner renames it in Settings.

No personal data, tokens, endpoints, local file paths or credentials belong in this public repository.
