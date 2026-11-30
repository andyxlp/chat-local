# Delivery status and decisions

Handoff baseline: 2026-11-26. The loopback alpha supports OAuth-authorized reads, search, and atomic text publication in Edit, with locally approved commands in Run. The preliminary review accepted the prior loopback checkpoint. Native app, hosted connector, installer, and release gates remain pending.

## macOS Tailscale CLI fix · on-device read-only readiness PASS

- **PASS · pinned runtime and tests.** Runtime `a453c78a651a46eb70be5cdcd9ffe3bb892c3823` sets `TAILSCALE_BE_CLI=1` for Tailscale status, Funnel status, activation and owned-route checks. The desktop subprocess environment contains only the fixed system PATH, locale, home and explicit CLI flag. The bridge distinguishes signed-out, disconnected, device approval, missing executable, GUI invocation, timeout, malformed JSON, denied permissions, HTTPS/Funnel eligibility and route conflict. The subprocess and shutdown regressions passed, then `npm test` passed **96/96** with Node 26.13.1. [macOS Tailscale CLI documentation](https://tailscale.com/docs/reference/tailscale-cli?tab=macos)
- **PASS · real packaged app, 2026-11-30.** Rebuilt with `node scripts/build-macos.mjs .local/runtime` on arm64 macOS 26.5.2. The bundle `ChatLocal-a453c78-1796020357051/ChatLocal.app` passed strict signature verification and contains the runtime revision above. Opened the app in the normal macOS desktop and clicked **Check Connection Readiness** against installed Tailscale 1.104.7. The window displayed “Tailscale connected. HTTPS certificates and Funnel are allowed. Port 443 is clear.” The access status stayed Off. Funnel configuration was empty before the check and after Quit. There was no MCP listener on port 47382 and no persistent OAuth registration was created.
- **NOT RUN · public activation and ChatGPT.** This checkpoint assesses prerequisites. Public TLS and discovery, hosted pairing, fixture read, pause/resume, revocation and live owned-route shutdown require review and exact authorization for this build. No Tailscale settings were changed. [Trial procedure](OWNER_CANDIDATE.md#hosted-setup-after-review)

## macOS candidate cleanup · review complete, hosted startup failed

- **PASS · shutdown regression.** Runtime `7963b3ea213f9223a2fc685d80bb6e7dac24ecdf` assigns the shutdown promise before readline can emit close. The desktop bridge process test sends quit and SIGTERM while a fake owned route tears down. Before the fix the process exited after the stop signal and before the route closed. After the fix it recorded one Off action and exited after the delayed route close.
- **PASS · status scope.** Desktop authorization uses the selected workspace and exact current registration from the daemon. Pairing phase comes from the pairing state. Hosted read activity only appears for an active scoped grant. Exact fixture verification is labeled as the local rehearsal. The failed-core instruction says to quit and reopen the app.
- **PASS · rebuild and verification.** On Apple Silicon macOS 26.5.2 with Node 26.13.1, the focused tests, real local Chrome recovery run, strict ad-hoc bundle signature verification and `git diff --check` passed. First full run had one existing foreground-command timing assertion while the browser and build were running. A separate full run passed 94/94. The owner bundle is stamped with the runtime commit above.
- **PASS · independent review and CI.** The owner reported that the independent source-and-CI review closed the cleanup findings for `7963b3e`. GitHub run `46357969629` succeeded on PR head `f4fa6a0`, which adds only documentation to that runtime. The owner reported 94 passing tests, including shutdown. [GitHub Actions run](https://github.com/andyxlp/chat-local/actions/runs/46357969629)
- **BLOCKED · existing ChatGPT plugin registration.** The owner saw no Edit or Manage control for ChatLocal M2 Review. No supported OAuth credential edit was verified for this workspace. The owner authorized a separate private test plugin with the rebuilt app's persistent registration and disposable Review-only folder. Plugin creation was deferred until the public route could be verified. [OpenAI custom MCP setup](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
- **FAIL · native hosted startup, 2026-11-30.** In the signed `7963b3e` build, after the owner selected Start Review Connection, ChatLocal returned to Off and displayed its Tailscale sign-in message. The Mac was signed in and Tailscale 1.104.7 reported Running, HTTPS certificate eligibility and the Funnel capability. A read-only check with the bundled Node and the app's exact `PATH`, `LANG` and `HOME` environment reproduced the failure. Both `status --json --peers=false` and `funnel status --json` exited 0 and wrote `Tailscale.CLIError error 3` instead of JSON. Repeating those two read-only commands with only `TERM=dumb` added returned valid JSON and reported Running with no Funnel config. This isolates the startup failure to the app's Tailscale subprocess environment. The bundled runtime was not changed.
- **PASS · failed-start containment.** The app stayed Off and had created no persistent registration. After Quit, the app and bridge had exited, port 47382 had no listener, and Funnel reported `No serve config`.
- **NOT RUN · hosted candidate.** Public TLS and metadata, ChatGPT OAuth and approval, exact returned fixture text, menu-bar Pause/Resume, revocation and live owned-route shutdown remain unverified for this build. [Trial procedure](OWNER_CANDIDATE.md#hosted-setup-after-review)

## Usable macOS candidate · local review checkpoint

- **Build.** Started at PR #1 head `9b7e5af22869445901c59fce04cd5499ce4ff06f`. Owner runtime `b3d2d18c8a13c9e64ef2735c37b245e90f7d3d4e`. Apple Silicon on macOS 26.5.2, build 25F84. Native Swift/AppKit, bundled Node 26.13.1 and native file helper. No dependency version changes or additional runtime framework. The ad-hoc app passed `codesign --verify --deep --strict`. App bundle occupies 171 MiB, including 140 MiB for Node. Developer ID signing and notarization are **NOT RUN**. [Owner procedure](OWNER_CANDIDATE.md)
- **PASS · real Chrome authorization and recovery.** Chrome 158.0.8127.38 used an isolated profile and PIN-bound synthetic localhost HTTPS with a separate loopback callback origin. Baseline trace showed `GET authorize 303 → GET pair 200 → POST pair 409` while waiting, then an approved form POST `303` and resume GET `303`. Chrome reported a CSP form-action block and never reached the callback. This reproduces a redirect interruption locally. The original hosted interruption remains unconfirmed. The repaired form POST redirects to a same-origin GET page that initiates the resume navigation separately. The callback received the matching state and a code with no cross-origin referrer. Token exchange succeeded once and a repeated exchange failed. [Browser trace runner](../scripts/browser-pairing.mjs)
- **PASS · browser recovery.** Actual browser refresh and Back reached appropriate status pages. A synthetic resume interruption returned `503`; revisiting the authenticated pairing page resumed one grant. Duplicate submissions from two Chrome tabs created one grant. Denial reached the callback with `access_denied` and no code. Expiry advanced the server clock in the fixture and produced `410`. Restart during pairing produced `410` for the old page and no retained grant. Origin, session and exact callback checks remain in force.
- **PASS · native rehearsal.** The exact owner bundle opened a real folder picker. One native approval led to an MCP read that matched the generated `sample.txt`. Window Pause, Resume, Revoke Access and Stop worked. Close to Menu Bar closed the window while the child remained running. Quit stopped the app and child. The public consent prompt opened and was canceled. Status-menu item clicks could not be observed through the computer-control surface and remain **NOT RUN**. The native rehearsal uses a synthetic OAuth client; the separate Chrome check covers browser recovery.
- **PASS · local automated checks.** `npm test` passed 93/93, zero failures or skips. `node scripts/browser-pairing.mjs` and `git diff --check` passed. Suite counts accompany the browser and app evidence.
- **Measured · short idle sample.** After closing the owner window with a completed rehearsal, 21 process samples over 21.09 s measured RSS and CPU-time deltas. App median RSS 17.03 MiB (max 19.23), CPU 0.09% of one core. Node core median 26.44 MiB (max 48.33), CPU 0.47%. Combined median 42.98 MiB (max 66.05), CPU 0.56%. App initialization to local controls ready was 1.299 s in one launch. Tailscale baseline with Funnel off measured its app at median 12.25 MiB and 0.14% CPU, and its network extension at 21.50 MiB and 0.57%. Active Funnel overhead, repeated cold starts and long idle p95 remain **NOT RUN**.
- **NOT RUN · public candidate.** Funnel stayed off. Hosted ChatGPT, running-tunnel footprint, live route shutdown and reliability soaks remain open. The next gate is review of this exact candidate and owner authorization before any controlled public test. Once hosted pairing and read work, prioritize same-endpoint restart, refresh, three-hour idle and the planned longer reliability tests. Remaining parity, updater and additional clients follow. [Active sequence](IMPLEMENTATION_PLAN.md#active-delivery-sequence)

## M2 First Real ChatGPT Connection · local preparation PASS, live validation BLOCKED

- Continued from `8b35b956afde736b6595537f41b06a17d255f74a` on `feature/chatlocal-v1`, draft PR #1. Tested implementation `d56c0cb05d4113fc0427749d491d7c5d83c88a3d`. Tailscale Funnel is the selected transport. The pinned SDK, OAuth library and filesystem architecture carry forward. [ADR 0005](adr/0005-chatgpt-tunnel-feasibility.md) · [Controlled launch and stop procedure](../README.md#prepare-the-funnel-connection-locally)
- **PASS · local automated evidence.** On Apple M1 arm64, macOS 26.5.2 build 25F84 with Node 26.13.1, `npm test` passed 92/92 with zero failures, skips or cancellations. Adapted HTTP coverage includes canonical HTTPS discovery, secure cookies, exact callback and confidential-client validation, wrong resource/token, missing local approval, Host/Origin and forwarding rules, private-route denial, Review reads and denials, Edit publication, exact one-use Run approval with jobs disabled, pause/resume, same-origin and same-port restart with persisted grant, refresh rotation, revocation and shutdown. The CLI tested separate daemon, authorization, activity and mocked Funnel configuration status. Local portions of T02–T07, T10–T11 and T18–T19; S02–S07 and S18. Vendor TLS and public reachability remain outside that evidence.
- **PASS · local network isolation.** `sh scripts/check-loopback-network.sh` initially exited 71 because the outer tooling sandbox denied nested `sandbox-exec`. The same command passed under the script's own macOS network sandbox. Its off-machine control probe was denied and the disposable local demo completed. `git diff --check` passed.
- **PASS · GitHub Actions.** The macOS workflow completed successfully for checkpoint `58f07cba98a8daca3c0bf225197cb2a64903e75d`. The workflow installs locked dependencies, runs the audit and test suite, and runs the disposable demo. [Verify loopback alpha, run 4](https://github.com/andyxlp/chat-local/actions/runs/46211505204)
- **PASS · device preflight.** Previously the backend reported `Stopped`. After owner setup, `tailscale status --json --peers=false` reported `Running`, MagicDNS, HTTPS certificate eligibility for this Mac, and Funnel capability permitting 443. `tailscale funnel status --json` returned `{}` before and after local preflight. At `53771579f7781b5992b0f492ae71e385d5822fbc`, `npm test` passed 92/92 again. Using the actual configured origin and a disposable local fixture, the loopback smoke verified Off defaults, canonical OAuth metadata, denial without a token, denial of a forged Host and private owner route, and shutdown. No certificate was requested by ChatLocal and no ingress was enabled.
- **PASS · review and trial authorization.** Conditional pre-exposure verdict covered reviewed build `b6d235490a6d61a6e011e26748c47c7f4c7d7b32`. Owner authorized the disposable Review-only trial and reported device-only policy scoping. This Mac's effective Funnel permission and loopback target were verified. Saved policy scope was not independently verified. Fresh trial state had zero grants. [Review verdict](https://github.com/andyxlp/chat-local/pull/1#issuecomment-7253916977)
- **PASS · public HTTPS and discovery.** First external TLS attempt timed out. Retry via both public Funnel relays over the Mac's physical network interface verified TLS and `401` for unauthenticated MCP. OAuth metadata returned `200` with canonical resource and issuer and S256. Private owner route returned `404`. ChatGPT discovered OAuth, selected the stable callback, created the plugin, and opened the ChatLocal pairing page with the expected client and workspace scope. The first supervised window expired and Funnel was off when the owner returned. Reopened the same reviewed build and verified TLS and denial before pairing.
- **FAIL · hosted OAuth continuation.** Browser Continue returned `ORIGIN_DENIED` before local approval. Exact request Origin was not captured. Stopped under the review conditions. Grant list was empty. **NOT RUN:** local consent completion, token issuance, hosted file listing and reading, authenticated pause and restart, and live revocation. Writes, shell, jobs and fetch stayed disabled.
- **PASS · shutdown.** Set mode Off, interrupted the foreground Funnel and quit ChatLocal. Funnel status returned `{}` and loopback port 47382 had no listener. A follow-up request through a public relay failed TLS with HTTP `000`. There was no issued trial grant to revoke.
- **PASS · local pairing fix.** Commit `4519fe23db46eb16a9862e7d09ce7c258c156e69` changes the pairing page's referrer policy to `same-origin`. The previous `no-referrer` policy can make a browser form POST send `Origin: null`, consistent with the hosted denial. The exact hosted header was not captured. The new test failed on the previous header and passed after the fix. Same-origin continuation still requires local approval. Missing, null and foreign origins are denied after approval as well. The existing HTML test now checks the revised header. On the same Mac and Node 26.13.1, `npm test` passed 93/93 and `git diff --check` passed. Funnel stayed off. Hosted retest is **NOT RUN** pending review of this change. [Fetch Standard](https://fetch.spec.whatwg.org/#origin-header)
- **BLOCKED · supervised retry preflight.** Independent reviewer conditionally cleared runtime `4519fe23db46eb16a9862e7d09ce7c258c156e69` and owner authorized the retry. Fresh private state, zero grants, exact OAuth registration and unchanged synthetic fixture verified. The first probe did not meet the expected response checks. The second public probe received TLS-verified `401` on MCP, but the full preflight did not complete before the route was stopped. The pending OAuth metadata request reported a timeout. Confirmed empty Funnel configuration and no daemon listener after shutdown. Hosted pairing and tool tests were **NOT RUN** in this retry. [Incremental pre-exposure review](https://github.com/andyxlp/chat-local/pull/1#issuecomment-7255481851)
- **PASS · supervised retry public preflight and browser approval gate.** Both public relays verified TLS and returned MCP `401` plus `200` for both OAuth metadata endpoints. The existing ChatGPT plugin reached the pairing page, and Continue reached Waiting for local approval. Earlier pending requests were cleared after a pairing code appeared in a screenshot. A fresh matching request expired before approval. No grant was issued. **NOT RUN:** completed authorization and hosted tool calls. The eight-minute window ended. Follow-up checks found empty Funnel configuration and no daemon listener.
- **FAIL · approved browser continuation in fresh supervised retry.** Both public relays again passed TLS and returned MCP `401` and both OAuth metadata `200` responses. The local Review approval succeeded and the OAuth store saved the interaction result with an HTTPS resume URL. The browser reported `PAIRING_CLOSED`. At shutdown, no workspace grant existed and there had been no tool calls. Local loopback reproduction confirmed that after the first approved POST returns a resume redirect, repeating that POST before following the redirect returns `410 PAIRING_CLOSED` with no grant. Following the original redirect in the local fixture created a Review grant, which was revoked. The hosted status of the original redirect was not captured, so the cause of the incomplete browser continuation remains unconfirmed. Trial stopped with empty Funnel config and no daemon listener. No runtime changes.

## M1 Practical Local Collaboration · 2026-11-29

- **Baseline.** Continued from `ae7a1d1c1e5ea203ba5b48e607c49ecfd673058f` on `feature/chatlocal-v1` and draft PR #1. Retained MCP server/client 2.4.0 and Node adapter 2.1.2.
- **F03–F05, S06/S08–S10, T08/T09/T17/T22.** The standard launcher creates root and nested files in existing directories, replaces eligible files using expected hashes, and commits exact unique edits. Batch writes retain per-file outcomes. Tests cover concurrent same-hash edits, an intervening local write, a moved parent, protected paths, UTF-16BE BOM and CRLF preservation, cancellation, and recovery. Vietnamese NFC/NFD filenames with spaces, parentheses, commas, apostrophes, ampersands, plus signs and brackets were exercised through publication, reads or search.
- **F27.** `get_security_status` reports effective permissions, opaque workspace ID, access and Run expiration, required local approvals, and risks. Integration coverage checks Edit, Review and Run, with only the bound grant eligible for commands and opted-in jobs.
- **Actual checks.** On Apple M1 arm64, local APFS, macOS 26.5.2 (25F84), and Node 26.13.1, final `npm test` passed 86/86 with zero failures or skips. An interim run failed a search assertion that expected pre-edit text after a committed UTF-16 edit. The fixture now verifies both old and new search results. `printf 'approve\\n' | npm run alpha:demo` exited 0 after local OAuth consent, read, stale conflict, preview, nested create, edit, search, exact command approval and execution, rejection of approval reuse, and revocation. `git diff --check` passed.
- **S08/S10 assumption change.** [ADR 0004](adr/0004-practical-workspace-writes.md) defines the local-writer race, same-volume staging and metadata limits. ChatLocal serializes its writes and revalidates identity and hashes at commit. An uncoordinated local process can still race the last check. Re-read the hash after an uncertain result. Public exposure remains disabled.
- **F14/F15 deferred.** The isolated Git index and loose-object readers remain tested. A safe Git status and diff still need a containment-checked repository metadata reader, bounded HEAD/index and object resolution (including standard packed repositories), and protected-path filtering of results. Using subprocess Git against arbitrary workspace configuration could introduce indirect execution. No Git MCP endpoint is exposed.
- **Remaining validation.** Power-loss durability, filesystems beyond the tested local macOS volume, hosted ChatGPT, a stable HTTPS tunnel, desktop app and installer, and final release review remain open. M1 covers the local milestone only.

## Engineering checkpoint · 2026-11-29

Historical results for the earlier checkpoint at `ae7a1d1`. The M1 entry above supersedes its file publication status.

- **Working tree and ancestry.** The `ChatLocal` checkout on `feature/chatlocal-v1` was clean at `b583fa7ce88d9779e51f5d68972dc35d1585745a`. Local and GitHub `main` were both `852f02ab26c7653bb72281938fa912ed7db7e14e`. `git merge-base --is-ancestor 852f02ab HEAD` exited 0 and `git merge-base HEAD main` returned the handoff commit. The checkpoint adds SDK evidence, session assertions, and this status. Runtime code and dependency pins match the audited tree.
- **Working functionality.** The standard development launcher starts off. The owner uses a private Unix socket to choose a workspace, consent, scope or revoke access, and view activity. OAuth supports registered clients, exact redirects, S256 PKCE, and persisted refresh rotation and revocation. The loopback listener serves bounded workspace reads, directory listing, search, metadata and hash-checked edit previews. Timed Run mode supports individually approved foreground commands and opt-in background jobs with scoped monitoring and cancellation. Public HTTPS fetch is separately opt-in and was exercised with synthetic TLS. Git index and loose-object readers pass isolated format tests.
- **Checks run.** Apple M1 arm64, macOS 26.5.2 (25F84), Node 26.13.1, npm 11.20.0, Apple Git 2.39.5. Baseline `npm test` passed 81/81. After adding the session assertions, the focused harness passed 4/4 and `npm test` passed 81/81 again, with zero failures or skips. `printf 'approve\\n' | npm run alpha:demo` exited 0 after OAuth, read, stale-edit rejection, preview, synthetic copy and revocation. `npm audit --ignore-scripts --cache .local/npm-cache --json` reported zero known vulnerabilities. See the [SDK checkpoint ADR](adr/0003-mcp-sdk-checkpoint.md) for compatibility, cancellation and footprint evidence.
- **Open security work.** Standard workspace file creation and in-place replacement remain gated pending commit-time containment (F03–F05, A06/A10). Preview copy is enabled for the disposable demo. Approved shell commands run with the owner's OS permissions. Production DNS/TLS routing and public-edge controls remain unverified. The earlier preliminary G1 pass covers enabled standard loopback controls. Independent review of this checkpoint and explicit owner authorization are pending before any public tunnel.
- **Remaining delivery work.** Git repository access, packed objects and MCP Git tools remain pending. The supported tunnel, AppKit controls, final pagination/binary workflows, updater parity and owner installer remain open. Hosted ChatGPT OAuth, same-URL recovery, production-edge checks, 8-hour and 24-hour soaks with the idle and sleep/wake sequence, final resource targets and signing are **NOT RUN**. They require later real-device, account, or owner-assisted validation. Release review and owner sign-off remain pending.

### Run the current build

On an Apple Silicon Mac with Apple Command Line Tools, select Node `26.13.1` from `.nvmrc` and run from the repository root.

```sh
npm ci --ignore-scripts
npm run alpha:demo
```

Type `approve` for the synthetic demo. For the advanced loopback launcher, run `npm run build:native` after installing dependencies. Prepare a disposable workspace, a separate owner-private state directory (`0700`, no extended ACL), and an owner-private `client.json` (`0600`) with `client_id`, exact HTTPS `redirect_uris`, and `token_endpoint_auth_method` as described in the [README](../README.md#run-the-local-alpha). Run `npm run alpha -- STATE_DIR WORKSPACE STATE_DIR/client.json` with absolute paths. The listener defaults to `127.0.0.1:47382`. Enter `quit` or press Ctrl-C to shut down.

## Engineering decisions (initial, confirm in Phase 0)
| Decision | Rationale / status |
|---|---|
| macOS-first, native menu bar | Owner uses Mac and wants lightweight tray/background UX; exact OS/Intel support unverified. |
| Node.js core initially + Swift/AppKit | Retain existing tool behavior with minimal overhead; choose current LTS and vetted MCP SDK after spike; rewrite only with measured benefit. |
| No mandatory Docker, VM or Electron | Owner prioritizes lightness and native commands; residual same-user shell risk explicitly accepted as functionality, not unqualified safety. |
| Stable Funnel candidate, named Cloudflare alternative | Owner permits engineering choice; confirm actual setup/compatibility and limitations; Quick Tunnel dev only. |
| Remote off, Review default, local approval | Security-first defaults with accessible toggles; per-client ceilings, per-command approval, time-limited grants. |
| Independent local control listener and standard MCP | Separate admin from remote ingress, avoid proprietary protocols and hidden access. |
| Performance targets and soak thresholds | Initial engineering acceptance targets, not measured claims. |
| Upstream repository monitoring, reviewed updates only | Preserve useful features without granting upstream runtime trust. |
| Public fork remains public unless owner changes settings | Do not put any private files, credentials, live URLs, identifiers or logs in repo. Repository rename requires settings operation; source and product identity are ChatLocal. |

## Evidence gaps / open decisions
- Actual macOS architecture/version, tunnel installation availability, signing/notarization credentials and distribution method.
- Actual account tier/custom connector availability and supported auth/transport revisions for the owner’s ChatGPT web connector. Actual provider tests remain NOT RUN.
- Exact cause of observed 2–3h failures unknown; stale dashboard defect is source-confirmed only.
- Authorization library integration, measured CPU/RSS/startup/installer size, OS-level file race defense and safe Git inspection strategy.
- Confirm token TTL/rotation behavior against real clients; no insecure exception.
- Need actual local hardware, test accounts and owner consent for public synthetic tunnel, real provider and soak tests. No production folder for tests.
- Repository slug may remain easy-mcp if connector cannot rename it; owner can rename in GitHub Settings. GitHub fork relationship and MIT history remain intentionally preserved.

## Phase status
| Phase | Status | Evidence |
|---|---|---|
| Specification/handoff | COMPLETE (documentation only) | README, AGENTS, linked docs and reference snapshot |
| 0 Discovery/baseline | PASS (G0, synthetic scope) | See evidence below |
| 1 Secure foundation | PASS (preliminary G1 for the earlier loopback controls) | M1 enables ordinary publication and replacement for eligible local workspaces under ADR 0004. Release review is pending. |
| 2 Execution/parity | M1 implemented, remaining parity open | Owner-approved commands and jobs, separately enabled public fetch, and effective permissions over loopback. Git inspection endpoints deferred. |
| 3 Connectivity | M2 local preparation PASS, live trial BLOCKED | See M2 evidence above |
| 4 Desktop | NOT STARTED | — |
| 5 Interop/enhancements | NOT STARTED | — |
| 6 Validation/release | NOT STARTED | — |

## Phase 0 evidence

2026-11-27 · branch `feature/chatlocal-v1` · baseline `852f02a` · Phase 0 implementation `88e8ee9` · Apple Silicon macOS 26.5.2 build 25F84 · Node 26.13.1 / npm 11.20.0.

- Node archive verified against the official SHA256 listing. The global npm cache could not be written in this workspace. Installation succeeded with `npm install --cache .local/npm-cache --ignore-scripts`. The lockfile records exact packages and integrity.
- `npm test` passed 4/4. The tests cover SDK list/call, stateless 2025-11-25 initialize/call, fixture authorization and local route boundaries, and clock/tunnel test doubles. This is partial T18 evidence; the product acceptance test remains NOT RUN.
- `npm run benchmark` completed five harness listener starts (0.37–4.94 ms) and fixture reads (1.56–5.93 ms). Final process RSS was 125,960,192 bytes with both SDK client and server loaded. T27 remains NOT RUN; measure the daemon and native app separately before optimizing.
- `npm audit --ignore-scripts` reported zero known vulnerabilities for the locked dependency set at test time. Independent review remains NOT RUN.
- See [runtime and trust boundaries](adr/0001-local-harness-and-trust-boundaries.md) and the [F01–F30 inventory](adr/phase-0-parity-baseline.md). ChatGPT is the sole v1 client; T24/T25 are deferred. The local Tailscale CLI failed to load preferences. Real tunnel testing requires the security gate and owner approval; T20–T23 and installer tests remain NOT RUN.

## Phase 1 evidence

2026-11-27 · branch `feature/chatlocal-v1` · Apple Silicon macOS 26.5.2 build 25F84 · Node 26.13.1 · MCP SDK v2 · oidc-provider 9.15.1.

- `npm ci --ignore-scripts` succeeded with workspace-local npm cache. `npm test` rebuilt the macOS file helper and passed 10/10. A separate CLI smoke run on a disposable workspace verified startup in Off, transition to Edit, return to Off, and quit.
- Partial T03–T07/T18: loopback MCP and owner-authenticated Unix control separated. Synthetic OAuth flow verifies matching local consent, S256 rejection for wrong verifier, durable grants across restart on the same loopback resource, refresh rotation and grant revocation on replay. The adapter test verifies atomic consumption and durable deletion of a token family. Both 2026-07-28 and 2025-11-25 Streamable HTTP exercised locally.
- Partial T08–T10/T17: authenticated calls read one bounded UTF-8 file and create one new file atomically. Symlinks, hardlinks, traversal, absolute paths and a synthetic `.env` were rejected. Review denies writes, Off denies MCP access, and competing creates produce one success and one conflict.
- Auth uses a pinned `oidc-provider` dependency, a private SQLite DB with hashed record keys, and single-use approvals held in memory. Defaults are Off and Review. The local API rejects browser origins and checks Host plus owner-held control credential. Documented CLI is for local synthetic development.
- `npm audit --ignore-scripts` reported zero known vulnerabilities at test time. Full abuse, expiry, concurrent refresh, revoke-during-stream, filesystem race and third-party review evidence remain pending.

### Workspace file tools

- `npm test` rebuilt the macOS helper and passed 10/10, including new assertions in the authenticated MCP integration test. `git diff --check` passed. Fixtures verify nested reads, line ranges, per-file batch read outcomes, search filtering, list pagination, directory metadata, unchanged originals after hash conflicts, batch write preflight and partial outcomes, unauthorized tool list/call rejection, and refusal after a workspace root replacement.
- Partial F01–F08/T02/T08–T10/T17. Nested paths use descriptor-relative walks and root/parent identity checks. Creates remain limited to direct children with same-volume private staging. List scans at most 1,024 directory entries per directory. Recursive search caps depth at 20, scans at most 512 entries and reads at most 128 files. Read batches cap serialized item payload at 128 KiB. UTF-8 is the supported alpha encoding. Pagination offsets refer to the workspace observed on each call.
- F03/F05 in-place commits remain blocked. The available macOS rename operations can publish to an absent name or swap names atomically. They provide no expected-inode or expected-content predicate. Separate hash validation followed by rename leaves a race with uncoordinated local writers. Matching hashes permit read-only previews and stale hashes produce `VERSION_CONFLICT`. [Apple XNU rename documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2)

### Local activity and refresh evidence

- `npm test` passed 11/11 on the Phase 1 environment above. `git diff --check` passed.
- Partial F24/S17/T15: authenticated Unix controls and CLI show or clear local activity. The SQLite table records allowlisted operation names, outcome and timestamp. Tests cover private access, redaction, survival across restart, deletion, seven-day retention and a 1,000-event cap. Storage failures mark the in-process history as degraded. Diagnostic export preview and egress capture remain NOT RUN.
- Partial T03/T05: a second approval for the same pending pairing is denied. Four simultaneous refreshes after restart produced one rotation and three rejections. The replay invalidated both the newly issued refresh token and the prior access token. This was a loopback fixture with one configured OAuth client.

### Local workspace selection

- `npm test` passed 11/11 on the Phase 1 environment above. `git diff --check` passed.
- Partial F17/F18/P20/T10: the authenticated Unix control and CLI can select another absolute workspace path. Selection pauses MCP, cancels the previous dispatch signal, and clears pending pairings. An invalid selection leaves the current workspace available. Integration tests verify that the original grant is rejected for the new workspace after resuming Review, and works again when its original workspace is reselected. `get_current_project` returns only the approved opaque workspace ID. Selection applies to the current process. Native picker and restart-time selection UI remain pending.

### Grant-scoped request cancellation

- `npm test` passed 11/11 on the Phase 1 environment above. `git diff --check` passed.
- Partial S06/T06: a synthetic loopback MCP request with an incomplete body stayed connected after refresh replay before the fix. After the fix, deleting the durable grant family aborts its accepted requests and closes their connections. Local revocation uses the same storage path. Pause and workspace changes close all accepted workspace requests. A disconnected client also cancels its outstanding file operation. Completed filesystem changes can persist.
- The loopback regression exercises refresh-replay cancellation of a request awaiting its body, followed by rejection of new requests under the revoked grant. Streaming and child-process cancellation remain separate verification items.

### Access-token expiry and refresh recovery

- `npm test` passed 11/11 on the Phase 1 environment above. `git diff --check` passed.
- Partial S05/S06/T04–T06: a synthetic clock first exposed early access loss after the three-minute browser session expired. Issued tokens now follow the separately approved durable grant and their own configured lifetimes. The regression admits a loopback upload shortly before access expiry, closes it at expiry, shows that a new request with the expired token receives 401, and verifies that a refresh restores access without another pairing. Refresh replay still revokes the renewed family. Other auth expiry cases and external clients remain unverified.

### Request bounds

- `npm test` passed 11/11 on the Phase 1 environment above. `git diff --check` passed.
- Partial S16/T14: Unix control enforces a 2 KiB byte cap and strict UTF-8. Oversized declared and chunked control bodies return HTTP 413, malformed JSON returns HTTP 400. MCP enforces the 2 MiB cap in the Node adapter and protocol handler. The HTTP integration test verifies that an oversized declared length is rejected before body transmission.
- New OAuth authorization starts on `/auth` have a process-local limit of 20 per monotonic 60-second window. The test verifies HTTP 429 with `Retry-After` after malformed authorization starts and then verifies file access with a pre-existing grant. This loopback control does not exercise public-edge rate limiting or all abuse cases.

### Local diagnostics and startup redaction

- `npm test` passed 12/12 on the Phase 1 environment above. `git diff --check` passed. A disposable CLI smoke run verified the `diagnostics` report in Off and Review.
- Partial P11/F24/R10/S17/T15: the owner console previews JSON with loopback mode, workspace selection status, runtime, and counts for active grants and activity. The integration test confirms that the preview excludes bearer tokens, pairing codes, control credentials, URLs, client IDs, paths, filenames, and content. The MCP listener has no diagnostic route. Reporting stays local.
- The CLI red test showed that a malformed synthetic registration could appear in an uncaught JSON exception. Startup now reports a controlled error for registration and directories or an occupied port/socket. The green CLI test verifies a nonzero exit and that stderr contains only the controlled registration error. Native copy/export UX and egress capture remain pending.

### Workspace encoding and edit previews

- `npm test` passed 12/12 on the Phase 1 environment above. `git diff --check` passed.
- Partial F01/F02/F05/F07/T17: reads and search support UTF-8 and BOM-marked UTF-16LE/BE. Source hashes and sizes use original bytes. Raw byte ranges reject split encodings. The MCP fixture verifies UTF-16 ranges, both byte orders in a batch, recursive search, and a preview whose encoded hash preserves BOM, byte order, and unchanged CRLF line endings. The original file remained byte-for-byte unchanged. New-file writes still default to UTF-8. In-place commit remains unavailable.

### Encoding-preserving copies

- `npm test` passed 12/12 and `git diff --check` passed.
- Partial F03–F05/T17: `write_file` and `write_files` accept UTF-8 and BOM-marked UTF-16. UTF-8 without a BOM remains the default. An authenticated MCP test writes a copy of an edit preview in UTF-16BE and verifies the exact bytes and hash. Attempts to replace the new copy conflict. UTF-16 without a BOM is rejected, and batch preflight rejects encoded output over 256 KiB before writing any file in the batch. In-place edits remain unavailable.

### Local pairing denial

- `npm test` passed 12/12 and `git diff --check` passed.
- Partial S04/T03: the owner can deny a matching request via the authenticated local console. The denial survives a pause/resume cycle. Later approval fails. Browser continuation returns OAuth `access_denied` to the registered redirect with the original state, without a code or stored grant. The pairing code is hidden once the decision is made. A subsequent, separately approved request still succeeds.
- Pairing state is marked consumed before awaiting grant issuance or the denial redirect. Pause and workspace changes cancel open or approved pairings while retaining terminal decisions until expiry. The owner can make one decision per pairing.

### Local daemon crash recovery

- `npm test` passed 14/14 and `git diff --check` passed.
- Partial R06/R07/T22/T26: a separate owner-private SQLite lease serializes daemon startup for one state directory. Recovery probes the reserved owner socket and removes it only after a refused connection and a matching inode recheck. A live instance or unrelated file blocks startup.
- A synthetic process test demonstrated a stale socket after SIGKILL, then verified restart on the same port with the existing OAuth database inode. The listener rejected unauthenticated traffic after restart. A second test verified that a non-socket at the reserved path is preserved. Real connector recovery, wake, soak, and native app supervision remain unverified.

### Workspace boundary checks

- `npm test` passed 14/14 and `git diff --check` passed. The loopback fixture rejected a protected hidden configuration folder as a workspace, including selection through a symlink alias. It rejected a named pipe in read and metadata calls, filtered it from directory listings, and rejected substituting the approved workspace root with a symlink.
- Partial S08/S09/T08/T09: the helper reopens the canonical root and staging paths with no-follow checks and compares directory identity. Reads also verify change time before returning file bytes. Canonical workspace selection rejects hidden or protected directory components and ancestors of the home directory.
- Nested creates remain disabled. SDK 15.5 on the tested host exposes `RENAME_NOFOLLOW_ANY` but lacks `RENAME_RESOLVE_BENEATH`. Current XNU documents the latter for enforcing directory containment during rename, so its behavior remains unverified on this installation. Concurrent mount and path replacement stress tests remain pending. [Apple XNU rename documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2)

### OAuth resource and issuer checks

- `npm test` passed 14/14 and `git diff --check` passed.
- Partial S03/S05/T04/T05: the pinned OAuth provider previously accepted a refresh request with the resource omitted. The issuer now requires exactly the configured MCP resource for authorization and token issuance. Fixtures verify rejection of omitted resource on authorization, code exchange and refresh, and rejection of an unrelated resource on refresh. A subsequent valid refresh succeeds. An invalid code exchange may consume that code within the provider.
- The loopback fixture verifies that discovery advertises S256 and the expected issuer/resource, that authorization success and denial return the advertised issuer, and that an unregistered redirect is refused without redirection. Actual ChatGPT connection and external HTTPS remain unverified. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

### One-command loopback demo

- `npm test` passed 16/16 and `git diff --check` passed. `npm run alpha:demo` was exercised with both approval and denial.
- The approval path starts the actual daemon on loopback with a disposable workspace, waits for terminal approval, exchanges an S256 OAuth code, calls MCP read and write, verifies the created bytes, revokes the grant, and verifies HTTP 401 for the old token. Denial returns OAuth `access_denied` without issuing a grant. Both paths stop the daemon and clean up the fixture. The demo emulates the browser client and does not follow its synthetic callback off-device.
- This is a runnable owner smoke test for the local alpha. ChatGPT, tunnel, native packaging, and release acceptance remain unverified.

### Pending pairing visibility

- `npm test` passed 16/16 and `git diff --check` passed.
- Partial P06/S04/T03/T07: the owner-side `pairings` command lists the pending request ID, local registration, redirect origin, scope and expiry. Only the authenticated Unix socket exposes this list. Pairing codes and full redirect URIs are excluded. The browser displays the locally registered client ID alongside the redirect origin.
- The integration fixture verifies that denied and expired requests disappear from the list, missing control credentials are rejected, the MCP listener does not expose the list, and an expired pairing cannot be approved or completed.

### Unicode workspace filenames

- `npm test` passed 16/16 and `git diff --check` passed.
- Partial F01/F03/F04/F06/F07/S08/S09/T08/T09/T17: authenticated MCP can read, list, search, and create files named with Unicode letters, marks, or numbers and common punctuation. Tests use Vietnamese names with spaces, reject control-character names, and verify that a batch rejects NFC/NFD aliases before creating either target. Path components remain byte-bounded. Protected matching uses normalized names and excludes invisible Unicode code points. Native lookup still uses the original approved path spelling.

### Separate OAuth client grants

- `npm test` passed 16/16 and `git diff --check` passed.
- Partial P06/S03/S20/T03–T06: the local alpha accepts one registration object or an array of up to eight clients. Newly issued grants show the registered client in the owner console. Resource checks bind the token to the configured client and its OAuth grant before resolving the workspace grant. Existing grants without a recorded client label still use the authoritative OAuth grant binding.
- The loopback fixture uses a public client and a confidential client in the same browser session. It verifies separate approval, rejection of a code exchange under the wrong client, rejection of an incorrect client secret, and continued MCP read access for the second client after revocation of the first client's family. Live hosted-client isolation and future job/session ownership remain unverified.

### Client attribution in owner activity

- `npm test` passed 17/17 and `git diff --check` passed.
- Partial P11/F24/S17/T15: owner-only activity includes the locally registered client ID for authenticated tool calls and matched pairing decisions. An explicit revocation records the client when its binding contains that label. Control-only events and older activity rows have no client label. The SQLite migration preserves older history.
- The loopback tests verify client attribution for two locally registered clients, preserve redaction of secrets and workspace data, and verify that the shareable diagnostic preview still omits client IDs.

### macOS CI for the loopback alpha

- Added a pull-request and manually triggered workflow on GitHub's Apple Silicon `macos-26` runner. It uses read-only repository permissions, disables persisted checkout credentials and dependency caching, pins both action commits and the Node version, and runs a locked install, dependency audit, tests, and synthetic owner demo. No deployment step is configured. [GitHub-hosted runner reference](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job)
- Locally verified YAML structure and action inputs against the pinned files. A clean `npm ci --ignore-scripts --no-fund --no-audit` with workspace-local cache succeeded. `npm audit --ignore-scripts --audit-level=high` reported zero known vulnerabilities, `npm test` passed 17/17, the approval demo passed, and `git diff --check` passed.
- Hosted GitHub Actions result is NOT RUN. Local results do not establish hosted runner compatibility, independent review, actual ChatGPT pairing, or a release gate pass.

### Standalone daemon benchmark

- `npm test` passed 18/18 and `git diff --check` passed. `npm run benchmark:daemon` now measures five fresh daemon processes and a default ten-minute idle interval. It uses a synthetic workspace and OAuth registration with the daemon in Off mode. No client SDK, app UI, tunnel, or job runs inside the measured process.
- A short five-second harness check on Apple M1 with Node 26.13.1 measured median process readiness of 173 ms and two RSS samples of 86,671,360 and 109,461,504 bytes. These samples are smoke evidence only.
- The ten-minute baseline (`0f010fc`, `npm run --silent benchmark:daemon`) exited 0 on Apple M1, macOS 26.5.2, Node 26.13.1. Five fresh starts reached a 203 ms median and 492 ms max. Across 121 samples over 600.006 seconds after the ten-second warmup, Off-mode process RSS was 12,599,296 bytes median and 17,825,792 bytes p95. Mean CPU was 0.078% of one core. The host also ran local development commands during this interval.

### Deferred MCP startup

- Phase 1 / partial T27 and A18. Compared with `0f010fc`, the loopback daemon loads the MCP SDK on the first authorized workspace request. OAuth and local controls are ready at startup. The request is tracked before loading the SDK so a pause, workspace change, revocation, token expiry, or disconnect can cancel it.
- `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1), including the OAuth-to-MCP demo and grant cancellation fixtures. `git diff --check` passed.
- `npm run --silent benchmark:daemon -- 5 1`, run alongside tests, reported two Off-mode RSS samples of 65,175,552 and 86,441,984 bytes, mean CPU 0.097% of one core, and median readiness 315 ms. These samples are smoke evidence only.
- The ten-minute deferred-load run (`e0a5a85`, `npm run --silent benchmark:daemon`) exited 0 on the same Mac. Five fresh starts reached a 132 ms median and 221 ms max. Across 121 samples over 600.003 seconds after the ten-second warmup, Off-mode process RSS was 12,959,744 bytes median and 17,858,560 bytes p95. Mean CPU was 0.073% of one core. Relative to the baseline, this run observed shorter startup and similar steady-state RSS. The benchmark runs overlapped and the host ran other local development commands, so this comparison does not isolate the startup effect. Both runs were below the idle core RSS and CPU targets in Off mode. T27/A18 remain open for active-mode memory and workloads, native dashboard, tunnel, and packaging.

### Reject binary content in text tools

- Partial F01–F05/F07/T17. Text reads and edit previews reject decoded NUL characters and malformed text with `INVALID_TEXT_ENCODING`. A byte range cannot return a text prefix from such a file. Batch reads report encoding failures per item, search skips those files, and new text writes reject embedded NUL characters. BOM-marked UTF-16 continues to work because validation checks decoded characters.
- The loopback regression first failed on a ranged read of synthetic NUL-containing content, then passed after validation moved to the shared text codec. `node --test tests/local-alpha.test.mjs` passed 2/2. `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. F29 binary transfer remains pending.

### Preserve CRLF in multiline edit previews

- Partial F05/T17. Matching still requires exact, unique original text and its expected SHA-256. In a consistently CRLF file, the preview converts bare LF in replacement text to CRLF. Mixed-ending files retain the replacement text as supplied. The preview hash describes the actual encoded output.
- The loopback test first reproduced mixed line endings in a CRLF UTF-16BE preview, then verified the corrected preview, its hash and exact copied bytes, and preserved original bytes. It also verified a mixed-ending preview. `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. In-place replacement remains open.

### Bounded file fingerprints

- Partial F08/T08/T17. `get_file_info` accepts optional `include_sha256`. The macOS helper uses the protected read path and CommonCrypto to hash approved regular files up to 256 KiB. It returns metadata and the digest from the same validated read without sending the file body to the daemon. Ordinary metadata calls keep their previous shape and do not read file content.
- The loopback regression first failed on the new flag, then verified the hash of raw binary bytes, rejection of directories, symlinks, hardlinks, protected paths and a FIFO, plus `LIMIT_EXCEEDED` above the read cap. `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1), including the native build with warnings as errors. `git diff --check` passed. Concurrent mount and path stress checks remain open.

### Darwin nested create compatibility probe

- Partial S08/T08/F03. On Apple M1 with macOS 26.5.2 build `25F84` and Darwin `25.5.0`, a standalone temporary C probe compiled with `/usr/bin/clang -Wall -Wextra -Werror` and exited 0. `renameatx_np` accepted `RENAME_EXCL | RENAME_NOFOLLOW_ANY | 0x00000020` for a new file in a synthetic nested directory. `cmp` confirmed the destination bytes. The SDK 15.5 header declares `RENAME_NOFOLLOW_ANY` and omits `RENAME_RESOLVE_BENEATH`. The probe used the numeric value published by Apple and left no production code or fixtures. [Apple XNU flag definitions](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/stdio.h)
- Apple’s current source applies `RENAME_RESOLVE_BENEATH` during pathname lookup, so the positive probe leaves concurrent parent movement and mount behavior unverified. Nested creates remain closed pending that evidence and review. The flag also provides no expected-file-content predicate for atomic replacement. [Apple XNU rename implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/vfs/vfs_syscalls.c)

### Cancel in-flight requests when switching workspaces

- Partial S06/S20/T06/T10. The synthetic loopback fixture leaves an authenticated MCP upload incomplete, then changes the selected workspace through the owner-only control socket. It verifies a connection reset, Off state after the switch, and rejection of the old grant for the new workspace even after resuming Review. `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1). This covers a pending upload and leaves active filesystem operation cancellation unverified.

### Bounded search pagination

- Partial F07/T17. Search stops when it has the requested page and one additional match to confirm continuation. If a directory scan hits the native entry limit, search returns the matches found before that limit and marks the result truncated. Within an unchanged workspace, offsets follow the same sorted traversal. Pages do not snapshot files across requests.
- The loopback regression first returned `LIMIT_EXCEEDED` for a complete first page followed by a capped directory. It now verifies the first page and its continuation, then confirms that the second page keeps its match and reports truncation. `node --test tests/local-alpha.test.mjs` passed 2/2, `npm test` passed 18/18 on Apple M1 (macOS 26.5.2, Node 26.13.1), and `git diff --check` passed.
- At `6990a87`, `npm run alpha:demo` with synthetic approval exited 0 and verified OAuth, read, write, and revocation.

### Review-mode daemon benchmark

- Partial T27/A18. `npm run benchmark:daemon -- 600 10 review` starts five fresh loopback daemons. For idle measurement, the benchmark selects Review through the private control socket on the fifth daemon, approves a synthetic OAuth request, and verifies an MCP read before and after the interval. The SDK client runs in the benchmark process and is excluded from sampled daemon RSS/CPU. The report includes connection time and both read latencies.
- The focused test first reported Off when Review was requested. `node --test tests/alpha-cli.test.mjs` passed 7/7 after implementation, and `npm test` passed 19/19 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed.
- The ten-minute run exited 0 after starting at `c95ca1e` with `npm run --silent benchmark:daemon -- 600 10 review`. Across 121 samples over 600.003 seconds, daemon RSS was 14,368,768 bytes median and 18,710,528 bytes p95. Mean CPU was 0.059% of one core. Five fresh starts took a median 139 ms and a max 245 ms. Authenticated MCP connect took 138 ms. The first and post-idle reads took 21 ms and 122 ms and both returned the expected fixture. Other development commands ran during the interval and the native helper was rebuilt, so the two read times do not form a controlled before/after comparison. Idle Review core measurements are below the targets. Broader workloads, dashboard, tunnel, and package measurements remain open under T27/A18.

### Revalidate the private state directory during file tools

- Partial S08/S09/T08/T09. The macOS helper now reopens the state directory without following symlinks and checks its approved device and inode, owner, and mode `0700`. It checks the directory again before returning file data, metadata or listings, or before committing a create. The same-volume staging requirement applies to creates.
- The loopback regression first read a synthetic workspace file after the state directory moved. It now verifies denial of reads, fingerprints, and listings while it is absent, rejection of a different `0700` directory at the old path, and denial after permissions widen. Restoring the original private directory restores the approved read. `npm test` passed 19/19 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Concurrent path and mount stress checks remain open.

### Bound concurrent authenticated MCP requests

- Partial S16/S20/T14. The daemon admits up to four active requests per registered OAuth client and sixteen total. Excess requests get HTTP 429 with `MCP_BUSY` and `Retry-After: 1`. Response completion or disconnect releases the slot. Unauthenticated callers do not consume these authenticated request slots, but still share the listener’s connection budget.
- The per-client fixture first got HTTP 405 after filling four slots. It now gets 429 and verifies that a second client can read and the first can read after disconnecting. A five-client fixture verifies rejection at the global limit and admission when the slots clear. `node --test tests/local-alpha.test.mjs` passed 3/3, `npm test` passed 20/20 on Apple M1 (macOS 26.5.2, Node 26.13.1), and `git diff --check` passed. Sustained public-edge load testing remains open.

### Restore root and creation metadata

- Partial F08/S08/T08/T17. `get_file_info` accepts `.` for metadata on the already-approved workspace root. It returns the relative name `.` and creation and modification times in Unix seconds. Regular-file metadata and fingerprints include creation time. Directory listings retain their prior fields.
- The loopback test first rejected `.`. It now compares root and file metadata against the synthetic fixture, verifies rejection of `..`, root hashing and root metadata after an inode replacement, and confirms that permission restrictions still apply. The native build passed with warnings as errors and `npm test` passed 20/20 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed.

### Advertise safe tool use through MCP

- Partial S12/P10/T18. ChatLocal tells the client to treat file contents and tool data as untrusted, explain elevated actions, wait for local approval, and check state before retrying a mutation. Authorization remains enforced by the daemon. The loopback regression first found no instructions in the 2025-11-25 handshake. It now verifies the same instructions in that handshake and in 2026-07-28 SDK discovery. `npm test` passed 20/20 on Apple M1 (macOS 26.5.2, Node 26.13.1). Actual ChatGPT rendering and behavior remain unverified.

### Refuse startup with corrupt OAuth state

- Partial S05/S16/T05. Startup runs SQLite `quick_check` and validates that OAuth records contain JSON objects. Failed initialization closes the database, including failures during statement preparation. Corrupt state is preserved for recovery.
- The regression first observed successful startup with a malformed OAuth record inside an intact SQLite database. It now verifies rejection for that case and for an invalid database file, no surviving control socket or MCP listener, preservation of the corrupt bytes or record, and recovery on the same port after repair of the synthetic fixture. `npm test` passed 21/21 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. This does not test schema-valid semantic corruption of token fields or an operator recovery interface.

### Verify authorization code and refresh expiry

- Partial S03/S05/T04/T05. A synthetic loopback fixture advances the clock across the configured lifetimes. An unused code is rejected at 60 seconds and an exchanged code is rejected on replay. An unused refresh token is rejected at 30 days. Another grant rotates successfully at days 28, 56 and 84 and then rejects refresh at day 90. All four negative exchanges return `invalid_grant` without issuing an access token. `npm test` passed 21/21 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Hosted client recovery after expiry remains unverified.

### Verify cancellation during native workspace search

- Partial S06/S20/T06/T10. The authenticated loopback fixture starts a search across 128 synthetic files and waits until Node reports an active child-process resource. Separate cases then pause the workspace and explicitly revoke another client's grant. Both close the response before search returns a result, clear the child-process resource, and record a failed search in owner-only activity. A fresh request with the revoked token returns 401. `npm test` passed 21/21 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. This evidence covers read-side search. An atomic create already committed before cancellation may persist, and job and long-lived stream cancellation remain open.

### Authorize native creates after staging

- Partial S06/S10/F03/F04/T06/T17. The macOS helper stages and flushes bytes, then waits for a commit signal from the daemon. The daemon checks cancellation and the grant's expiry before sending it. If the pipe closes before the signal, the helper discards the staged file. After the signal, the helper rechecks path identity before its exclusive rename. The signal is the handoff to the atomic filesystem operation. A create already authorized at that boundary can finish after a later cancellation, and an abruptly killed helper can leave an owner-private staging file.
- [Native create tests](../tests/workspace-create.test.mjs) verify that staged bytes remain invisible until commit and are discarded when the daemon closes the pipe. They also verify denial and cleanup for an expired or canceled request. `npm test` passed 23/23 on Apple M1 (macOS 26.5.2, Node 26.13.1), including the OAuth-to-MCP create and concurrent destination conflict tests. `git diff --check` passed. In-place replacement remains unavailable.

### Verify path replacement and volume boundaries

- Partial S08/T08/T17. Root-level creates request `RENAME_NOFOLLOW_ANY` together with `RENAME_EXCL`. Native tests wait for the staged-write acknowledgment, replace either the approved workspace directory or private state directory, then authorize commit. Both reject the commit, preserve the unrelated fixture in the replacement directory, and clean up their staged bytes. An occupied symlink also blocks creation and leaves the link and its target unchanged. `npm test` passed 27/27 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).
- A disposable APFS probe passed on the same host. It used `/usr/bin/hdiutil create -size 64m -fs APFS -volname ChatLocalFixture`, `hdiutil attach -nobrowse -mountpoint`, and `hdiutil detach`, with all data under a temporary directory. The managed shell could not configure the disk image, so the successful probe ran with approved host access. A workspace read returned the expected fixture while the volume was mounted. A create from state on a different device was denied. The same workspace handle denied reads after detach. The image and temporary directory were removed. This did not exercise mount changes during an active syscall.

### Clean up a stalled native create

- Partial S06/S16/R06/T06/T22. After staging, the native helper waits up to one second for the daemon's commit signal. A timeout discards the staged bytes and leaves the destination absent. The existing three-second subprocess timeout still bounds the whole operation.
- The [native create regression](../tests/workspace-create.test.mjs) held the daemon pipe open without authorizing commit. Before the fix the helper reached the outer `SIGTERM` timeout. It now exits normally with an error after about one second, leaving both directories empty. The focused suite passed 7/7 and `npm test` passed 28/28 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Forced termination during staging or a filesystem stall before the commit wait can still leave an owner-private staging file.

### Reclaim an individual staged file after helper termination

- Partial S08/S16/R06/T08/T22. The daemon assigns a random staging name for each create. If a signal terminates the helper and the daemon is still running, it attempts a bounded native cleanup of that exact name. Cleanup requires the pinned owner-private state directory and an owner-only, regular, single-link file. It does not scan the directory or act on caller-supplied paths.
- The native fixture killed a helper after staging and verified that the cleanup operation removed its file, preserved another similarly named file, and rejected a symlink. `npm test` passed 29/29 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Simultaneous loss of the daemon and helper, power interruption, or an unavailable state directory can still leave private staging bytes.

### Browser pairing feedback and origin checks

- Partial S04/S07/P06/T03/T07. If the browser submits Continue while approval is pending, the loopback endpoint returns HTTP 409 with a waiting page, the requested scope, and local approval instructions. A caller asking for JSON still gets `APPROVAL_REQUIRED`. Pairing pages set a no-store policy, suppress referrers, restrict form submission to the current origin, and disallow framing and base URLs.
- The loopback HTTP fixture first received JSON for the early browser submission. It now verifies the waiting page, hidden pairing code after approval, escaped display of a client ID containing HTML metacharacters, and rejection of missing or cross-origin POSTs even after local approval. The same-origin flow still issues a code. `npm test` passed 29/29 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Native browser and hosted connector walkthroughs remain open.

### Distinguish OAuth state startup errors

- Partial S05/S17/T05/T15. The local CLI now distinguishes an OAuth store open or verification failure from an invalid registration. It tells the owner to preserve the state directory and omits the underlying exception, path, and database content. The corrupt-store fixture first reproduced the generic configuration message and now verifies the exact redacted output and exit status.
- `npm test` passed 29/29 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). `npm run alpha:demo` with synthetic approval verified OAuth, file read, file create, and revocation at `cc80717`. `npm audit --ignore-scripts --audit-level=high` reported zero known vulnerabilities for the current lockfile.

### Verify the alpha demo under loopback-only networking

- Partial S01/S17/T15/T29. [The manual check](../scripts/check-loopback-network.sh) applies an extra macOS sandbox profile to the pinned Node process. It allows local TCP and the disposable demo control socket. A connection to the non-loopback test address `192.0.2.1:443` has to fail with a permission error before the script runs the demo.
- `sh -n scripts/check-loopback-network.sh` and `sh scripts/check-loopback-network.sh` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The managed shell could not apply a nested profile, so the successful check used approved host access. The control probe was denied, and the synthetic OAuth approval, MCP file read and create, and revocation all completed under the profile. This demonstrates that the exercised flow works with off-machine networking denied. Packet capture and egress verification for future daemon, tunnel, and updater workflows remain open.

### Verify redaction in MCP validation errors

- Partial S17/T14/T15/T18. Synthetic markers in malformed JSON, invalid batch-write arguments, and a missing path are excluded from the corresponding MCP errors. Both supported protocol revisions reject the invalid batch without writing a file. The marker is also absent from owner-only activity. These checks cover the exercised routes and inputs, with no production runtime changes.
- `node --test tests/local-alpha.test.mjs` passed 3/3, `npm test` passed 29/29, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Future command and provider diagnostics remain unverified.

### Validate persisted workspace grant bindings

- Partial S05/S06/S16/S20/T05. At startup, write, lookup, and owner listing, the OAuth store validates workspace grant IDs against the stored record and family keys. It also checks the workspace identifier, supported capability set, and numeric expiry. Valid older records without a client label remain usable and still resolve client identity through the OAuth grant.
- The store regression first accepted a string expiry inside valid JSON. It now verifies that string expiry, unsupported capabilities, and a mismatched grant ID all fail closed on live lookup and on restart. The test verifies that startup rejection preserves the record and that a repaired legacy fixture opens again. `node --test tests/oauth-store.test.mjs` passed 4/4 and `npm test` passed 30/30 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Validation covers ChatLocal binding fields and does not authenticate the entire database against a same-user writer.

### Apply protected-name checks to workspace selection

- Partial S08/S09/T08/T09/T10. The owner-only workspace selector now checks each component of the canonical workspace path using the same normalized protected-name policy as file tools. The regression initially accepted a folder inside a synthetic credential directory. It now rejects that folder and one inside a full-width spelling of `Library`. The original workspace remains available after a denied selection. A separate disposable probe confirmed that this Mac resolves alternate casing of the same APFS directory to the same canonical path.
- `node --test tests/local-alpha.test.mjs` passed 3/3 and `npm test` passed 30/30 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed.

### Verify owner controls stay separate from authenticated MCP

- Partial S02/S07/T02/T07. A valid loopback MCP bearer receives 404 for all eleven private control routes even with forwarded headers. The Unix socket rejects that bearer, and the TCP listener does not expose the control route even when given the disposable fixture's valid local credential. The Unix listener rejects browser fetch metadata. The TCP listener rejects a forged Host or Origin even when headers claim a trusted proxy value.
- The Host check uses Node's raw HTTP request API because `fetch` retained the URL-derived Host. `node --test tests/local-alpha.test.mjs` passed 3/3, `npm test` passed 30/30, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This is loopback evidence. Actual tunnel ingress behavior remains unverified.

### Remove duplicate plaintext OAuth credentials from persisted payloads

- Partial S05/S17/T05/T15. The pinned provider includes the opaque identifier as `jti` inside authorization-code, access-token, and refresh-token payloads. ChatLocal now omits that field when writing those records and supplies it to the provider from the presented value only after its hash matches a stored record. Startup removes the duplicate field from older records with SQLite secure deletion enabled. Other provider models keep their existing fields.
- The pre-fix loopback fixture found an unredeemed code in the main database file. It now checks that the code and issued access and refresh tokens are absent from that file, with successful authorization, restart, refresh, replay rejection and revocation. A separate migration fixture verified that older plaintext identifiers disappeared from the main database while all three credential types remained usable through their hashed lookup keys. `npm test` passed 31/31 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Historical backups, snapshots, and unmanaged copies are outside this migration.

### Bound OAuth token form admission

- Partial S16/S17/T05/T14. The loopback listener closes a token POST with a declared body above 56 KiB and returns HTTP 413. The pinned provider retains its own measured-body limit for chunked forms. The listener reserves at most eight active token POSTs. Excess exchanges return HTTP 429 with `Retry-After: 1`. Completion or disconnect releases a slot. The provider's default raw exception logging is disabled.
- The synthetic fixture verifies both oversized body paths, 429 at eight pending requests, a successful authorized workspace read while those requests occupy their slots, and normal provider handling after they disconnect. The suite still verifies refresh and rejection of replay. `npm test` passed 31/31 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The listener still shares a connection budget. Public-edge rate limiting and hosted client retry behavior remain open.

### Read client registration as bounded, strict UTF-8

- Partial S03/S16/S17/T01/T04/T14. The CLI reads at most 8,193 bytes from its opened owner-private registration file to enforce the 8,192-byte limit on actual input. It rejects size or timestamp changes during the read and decodes the bytes as strict UTF-8 before parsing JSON. Error output remains redacted.
- The regression first let an invalid byte through by substituting a Unicode replacement character. The CLI now rejects the file before initializing the OAuth database or binding a listener. `npm test` passed 32/32 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The test covers malformed encoding at startup. Concurrent configuration changes were not stress-tested.

### Validate the database and SQLite sidecars at open

- Partial S05/S08/S16/T05/T08. The shared state opener checks SQLite journal, WAL, and shared-memory paths before opening and after opening. Existing entries must be owner-only, regular, single-link files. It checks that the main database device and inode agree before and after SQLite opens it. Existing database files are inspected without opening an extra file descriptor that could interfere with SQLite's locks.
- The synthetic store test first accepted an untrusted sidecar. The test now verifies rejection and preservation of symlinks at each reserved sidecar path and of a group-readable sidecar. It verifies that the unrelated target retains its bytes and that the store opens when the fixture is repaired. `npm test` passed 33/33 on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Identity checks cover the observed startup snapshots. A same-user swap and restoration entirely within the SQLite open call remains outside that guarantee.

### Bind new grants to the approved OAuth redirect

- Partial S03/S05/S06/S20/T04–T06. New workspace grants store the SHA-256 digest of the exact callback approved by the owner. MCP access and token issuance check the digest against current registrations for the same client. Adding a callback preserves grants for callbacks still registered. Removing a callback blocks grants for that callback while it is absent. Older grants lack the redirect digest and retain the previous client-ID check. Owner revocation remains the permanent way to remove a grant.
- The loopback fixture first admitted an existing bearer after the owner removed the original redirect. It now verifies continuity when a second callback is added, token and MCP rejection after the approved callback is removed, and access after fresh consent for the replacement callback. `npm test` passed 33/33 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Hosted callback changes remain unverified.

### Verify resource binding and grant ceilings through restart

- Partial S03/S05/S20/R01/T04/T05/T10. A loopback fixture restarts the same state on a different port, verifies denial of the original resource's bearer, and verifies rejection of refresh with `invalid_target`. Restoring the original URL allows the original refresh token to rotate and read again without new consent. The fixture also verifies that entering Edit leaves a grant issued in Review read-only and creates no file.
- `node --test tests/local-alpha.test.mjs` passed 3/3, `npm test` passed 33/33, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). These are loopback restart checks. Stable HTTPS, hosted reconnect, and independent review remain unverified.

### Verify retained grants and pending pairing behavior during pause

- Partial S04/S06/R06/T03/T05/T06. The loopback fixture approves a pending OAuth request, pauses before the browser continues, and verifies HTTP 410 with no callback. It then rotates an existing grant's refresh token while Off, verifies `REMOTE_PAUSED` for its new access token, resumes Review, and reads with the same grant. `npm test` passed 33/33 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This test does not exercise tunnel shutdown or hosted retry. [Loopback test](../tests/local-alpha.test.mjs)
- [Workspace write commit decision](adr/0002-workspace-write-commit.md) documents the active create/preview behavior and the concrete evidence needed to enable in-place replacement and nested creation. The mandatory write requirements remain open.

### Remember explicit owner workspace selection

- Partial F18/P20/S08/S20/R07/T08/T10/T22. The authenticated local workspace command now saves the canonical directory path and opaque identity in private SQLite state. Startup can restore that choice only when the selected directory still has the same identity. Access starts Off. An explicitly supplied startup workspace overrides the remembered choice for that run. `workspace --clear` forgets the choice and pauses access. Revocation remains a separate action.
- The synthetic loopback test first lost the selection on restart. It now verifies same-directory recovery and read access with the original grant after the owner resumes, rejection of a replacement directory, restoration of the original directory, a temporary startup override, and durable clear. A direct CLI smoke test with `--remembered-workspace` confirmed fresh empty state, selection, restart, and `workspace --clear`. `npm test` passed 34/34 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The native picker remains open.

### Show the current workspace privately to the owner

- Partial P11/P20/F18/S07/S17/T07/T08/T15. `workspace` without arguments uses the authenticated Unix control to show the selected or remembered path and recheck directory identity. It distinguishes no choice, a temporary override, and an unavailable remembered directory. This read-only view makes no policy or grant changes. MCP and the shareable diagnostic preview continue to omit the path.
- The synthetic fixture first received 404 from the private view. It now verifies the fresh, selected, moved, overridden, replaced and cleared states and denial on the MCP listener and unauthenticated Unix socket. The direct CLI smoke test verified `workspace`. `npm test` passed 34/34 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The view checks directory identity at request time. The file helper still rechecks permissions and containment on each operation.

### Recheck workspace identity before enabling access

- 2026-11-28 · partial S06/S08/S20/T06/T08/T10 · `feature/chatlocal-v1`, baseline `0b5d453`. The owner control rechecks the selected path and directory identity before resuming or broadening access. A failed check leaves the service Off and reports `WORKSPACE_UNAVAILABLE`. Off and Edit-to-Review take effect immediately. An earlier asynchronous check cannot override a later mode decision, committed workspace change, or shutdown.
- The loopback regression first received 204 when escalating after a directory move. It now verifies escalation refusal and an existing bearer's `REMOTE_PAUSED` response, resume refusal when a replacement occupies the old path, and successful resume after the original directory returns. The focused test and `npm test` (34/34) passed on Apple M1 (macOS 26.5.2, Node 26.13.1). `git diff --check` passed. Live filesystem changes after this check still rely on per-operation file validation.

### Report unconfirmed create outcomes

- 2026-11-28 · partial S10/R08/T17/T22 · `feature/chatlocal-v1`, baseline `19814b7`. When a native create helper exits abnormally after the daemon attempts to authorize publication, the write tool reports `OUTCOME_UNKNOWN`. Batch writes report it for the affected item. A definite exclusive-name collision still reports `VERSION_CONFLICT`.
- The native regression intercepts the commit signal and kills the real helper at the handoff. The previous implementation threw `File unavailable`. The regression now confirms an unknown outcome and verifies cleanup of the private staging bytes with the destination absent in this fixture. The focused test, `npm test` (35/35) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The test covers the native failure boundary. A client disconnect may suppress the error response, and simultaneous daemon and helper loss may leave private staged bytes.

### Wait for file operations during daemon shutdown

- 2026-11-28 · partial R06/R08/T06/T22/T26 · `feature/chatlocal-v1`, baseline `0e17dd9`. Graceful shutdown first pauses access and closes the listeners, then waits for admitted workspace tool callbacks to finish before closing SQLite and releasing the daemon lease.
- A synthetic OAuth client started a create over loopback. The regression held the native helper's completion notification and previously observed daemon shutdown resolve early, even when the HTTP request handler was tracked. It now verifies that shutdown waits, a second daemon cannot acquire the lease while the first drains, and the canceled create leaves neither a destination nor staged bytes. The focused test, `npm test` (36/36), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Abrupt loss of both processes and native app shutdown remain unverified.

### Retain request capacity until file operations settle

- 2026-11-28 · partial S16/R08/T06 · `feature/chatlocal-v1`, baseline `14f7b70`. MCP admission counts a request until its response has closed and its workspace operations have settled. Disconnect still cancels immediately. A client cannot reclaim its slot while its native file operation is still cleaning up.
- The loopback fixture fills one approved client's four slots with one native create and three incomplete uploads. It disconnects the create while holding the native completion notification. The next request previously reached MCP and received 405. It now receives 429. The fixture still verifies that shutdown waits for the operation and retains the lease during cleanup. The focused test, `npm test` (36/36), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Sustained load and real connector behavior remain unverified.

### Preserve batch results at the work deadline

- 2026-11-28 · partial F04/S06/S16/R08/T17 · `feature/chatlocal-v1`, baseline `39b5050`. When a write batch reaches its work deadline, the response preserves confirmed results, distinguishes the interrupted item, and identifies later items that never ran. An unconfirmed commit keeps `OUTCOME_UNKNOWN`. Access cancellation and grant expiry still gate the response.
- The authenticated loopback regression injects a deadline during the second native create in a three-file batch. The old response discarded the earlier result with `FILE_UNAVAILABLE`. The new response contains the first file's hash, `OPERATION_TIMEOUT` for the interrupted file, and `NOT_ATTEMPTED` for the last file. The fixture verifies the first file's bytes and both other paths are absent. The focused test, `npm test` (36/36), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The test injects the deadline and uses the real loopback listener and file helper.

### Paginate bounded directory listings

- 2026-11-28 · partial F06/S08/S16/T08/T17 · `feature/chatlocal-v1`, baseline `c0b6501`. A directory that exceeds the native scan budget now returns paginated, approved entries with `truncated: true`. The helper still validates the workspace, directory and private state before accepting the result. A null continuation after truncation marks the end of the collected entries. Recursive search retains its bounded traversal.
- The authenticated fixture covers a directory with 1,024 child directories. It verifies two ordered pages, the final page without a continuation, and the truncation marker on each. The same fixture covers an ordinary listing and the separate search cap. The focused test, `npm test` (36/36), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Listing beyond the per-directory scan cap and snapshot pagination remain open.

### Recover by reauthorizing with fresh OAuth state

- 2026-11-28 · partial S05/S16/R07/T05/T22 · `feature/chatlocal-v1`, baseline `0f1713d`. The startup error now points the owner to the documented recovery flow. The owner keeps the old state directory and starts with a new private state directory on the original loopback port. Access starts Off and requires a new pairing approval.
- A synthetic fixture creates an approved grant, damages the old store, verifies fail-closed startup, and relaunches the CLI with the new state directory on the same loopback URL. It confirms the old bearer is denied before and after reapproval, the new bearer reads the fixture, and the damaged database remains byte-for-byte unchanged during recovery. Focused tests, `npm test` (37/37), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Native recovery UI and the hosted client's reauthorization behavior remain unverified.

### Require an owner-only state directory on macOS

- 2026-11-28 · partial S05/S07/S08/S09/S16/T05/T07/T08 · `feature/chatlocal-v1`, baseline `a37cf95`. Before opening SQLite or binding listeners, the daemon verifies the owner and mode and checks the pinned directory descriptor for an extended ACL. Extended ACLs and indeterminate queries are refused. The existing native staging check now uses the same validation before file operations and before create publication. [Apple descriptor ACL API](https://github.com/apple-oss-distributions/Libc/blob/main/posix1e/acl_get.3)
- The startup fixture previously accepted a mode `0700` directory with a synthetic ACL. It now refuses before creating state files and starts after the fixture ACL is removed. The staged-write fixture rejects publication if an ACL appears before commit and clears its temporary file. `npm test` passed 39/39 and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). `bash scripts/check-loopback-network.sh` passed the sandboxed synthetic demo and non-loopback denial outside the nested Codex sandbox. This checks the state directory at the recorded boundaries. Continuous monitoring of OAuth storage permissions remains unverified.

### Keep per-file read outcomes within the batch limit

- 2026-11-28 · partial F02/S09/S16/T08/T14/T17 · `feature/chatlocal-v1`, baseline `e9f7937`. `read_files` now reserves space for every item status within the 128 KiB serialized structured result budget. An item whose contents cannot fit receives `LIMIT_EXCEEDED`. Earlier results and later items that fit remain available in order. The accounting includes JSON escaping and the result envelope. The MCP text fallback represents the same result separately on the wire.
- The authenticated fixture previously received one batch-level failure when the second file exceeded the remaining budget. It now verifies the first file's content and hash, a per-file limit error for the escaped text, the invalid-encoding and protected-path outcomes, a later small read, and the final byte cap. The focused test, `npm test` (39/39), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Hosted-client payload limits remain unverified.

### Wait for canceled native reads to close

- 2026-11-28 · partial S06/S16/R06/R08/T06 · `feature/chatlocal-v1`, baseline `3fa2706`. Native workspace operations record process errors and settle when the child and its streams close. This preserves the request slot and the shutdown wait after a read cancellation. Create recovery also waits for the cleanup helper to close.
- The regression substitutes a controlled child to reproduce Node's abort-before-close event sequence. The old read promise rejected while the close notification was pending. It now remains pending until close and returns the original abort error. The focused lifecycle tests, `npm test` (40/40), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The loopback suite continues to exercise native search cancellation and real create cleanup. Long-lived job cancellation remains outside this phase.

### Bind staging cleanup to the original file

- 2026-11-28 · partial S08/S10/R08/T08/T17/T22 · `feature/chatlocal-v1`, baseline `604807a`. Native create cleanup now compares the entry with the open staged file before removing it. The staging acknowledgment also carries the file's inode. If the helper is killed after reporting that identity, daemon-initiated cleanup requires the same inode, device, private state directory, and file permissions.
- Disposable fixtures moved the staged file and put another regular file at the same name. Previously, both the failed-commit cleanup and the killed-helper recovery action removed the replacement. Both now preserve it. The recovery test also verifies that cleanup removes the original when restored to its assigned name. `npm test` (41/41) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). An interruption before acknowledgment or loss of both processes may still leave staged bytes. Cleanup checks identity immediately before unlinking within owner-private storage.

### Reclaim recorded staged writes on restart

- 2026-11-28 · partial S08/S10/S16/R08/T08/T17/T22 · `feature/chatlocal-v1`, baseline `f2e961f`. Before authorizing a root-level create, the daemon records its staging name and inode in private SQLite state. Startup reconciles up to 64 records under the daemon lease before opening either listener. The native helper validates the private staging directory and file, then takes a nonblocking exclusive lock before removing a matching file. A replacement or unrelated file is preserved. The journal stores no contents or destination path.
- The restart fixture seeds recorded, replaced and untracked files, then verifies only the recorded matching file is removed and both reconciled entries are cleared. The loopback write fixture reads the journal while a real create waits for publication. The native fixture verifies that recovery skips an active helper and only discards its original file after exit. `npm test` (42/42) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The record is created after staging acknowledgment. An earlier interruption can still leave untracked bytes. Simultaneous process termination and power loss remain untested.

### Journal the empty stage before writing contents

- 2026-11-28 · partial S08/S10/S16/R08/T08/T17/T22 · `feature/chatlocal-v1`, baseline `20da6a9`. The native helper first opens an empty private stage and sends its inode. It waits for the daemon to record the identity in SQLite before writing file contents. Publication has a separate authorization after the helper flushes the stage and the daemon rechecks cancellation and expiry.
- The native fixture previously found staged bytes before the journal acknowledgment. It now asserts that the stage is empty at that boundary. The authenticated loopback fixture holds the journal acknowledgment, reads the matching record from a separate SQLite connection, verifies zero bytes on disk, then allows staging and exercises cancellation before publication. `npm test` (42/42) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). An interruption before the journal insert can still leave an empty stage. Simultaneous process termination and power loss remain untested.

### Verify staged-write recovery after process termination

- 2026-11-28 · partial S06/S10/R06/R07/R08/T06/T17/T22/T26 · `feature/chatlocal-v1`, baseline `66e7d81`. An authenticated synthetic MCP request reached the publication boundary and left real staged bytes on disk. The fixture held the commit signal, stopped the native helper, and sent `SIGKILL` to the dedicated daemon process group. It confirmed both processes exited and the interrupted request received no success response.
- The restarted daemon used the same loopback URL, started Off, removed the original staged file, and left the destination absent. After the owner resumed Edit, the same grant could explicitly retry the create. The focused test, `npm test` (43/43), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This exercises process termination before publication. Power loss and a lost response after publication remain separate evidence gaps.

### Verify recovery when a create is published before its response is lost

- 2026-11-28 · partial S10/R07/R08/T17/T22/T26 · `feature/chatlocal-v1`, baseline `14990c7`. The loopback fixture lets the native helper publish a file, then withholds its exit notification from the daemon. It verifies the destination exists and the private journal record is still present before terminating the daemon. The client receives no success response.
- Restart on the same loopback URL preserved the published bytes and reconciled the journal. After the owner resumed Edit, a retry with different bytes returned `VERSION_CONFLICT` and the original bytes remained intact. Both crash fixtures, `npm test` (44/44), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This covers process loss after publication and before acknowledgment. Filesystem durability after physical power loss remains unverified.

### Flush publication before acknowledging a create

- 2026-11-28 · partial S10/R08/T17/T22 · `feature/chatlocal-v1`, baseline `669fff2`. After exclusive publication the macOS helper syncs the workspace and staging directories, then requests `F_FULLFSYNC` on the created file. An unconfirmed flush returns `OUTCOME_UNKNOWN` and keeps the published bytes. [Apple fsync documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/fsync.2)
- The regression lets the real helper publish a fixture and injects the flush-failure exit status. The previous dispatcher returned a generic error. It now reports an unknown outcome and leaves the expected bytes. `npm test` (45/45) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). A disposable local sample of 30 direct 256 KiB creates measured about 6.6 ms p50 and 9.0 ms p95. The sample excludes HTTP and OAuth journal overhead. Physical power loss and other filesystems remain unverified.

### Strengthen SQLite durability for grants and staged writes

- 2026-11-28 · partial S05/S10/R07/R08/T05/T17/T22 · `feature/chatlocal-v1`, baseline `18f425d`. The private SQLite connection for grants, workspace selection, and staging records requests `synchronous=EXTRA` and `fullfsync=ON`, and verifies both settings. Routine audit events use a separate connection to the same database with their previous sync policy. [SQLite durability settings](https://www.sqlite.org/pragma.html#pragma_synchronous)
- The connection regression observed `FULL` with `fullfsync` off before the change and now verifies the settings for both connections. `npm test` (46/46), including the process-kill recovery tests, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). A disposable SDK smoke sample of 30 authenticated 256 KiB creates measured 40.2 ms median and 50.0 ms p95 from MCP request to response. The sample is local and does not establish physical power-loss behavior.

### Route CLI stop signals through daemon shutdown

- 2026-11-28 · partial F20/S06/R06/T06/T26 · `feature/chatlocal-v1`, baseline `33fe979`. The alpha CLI now routes Ctrl-C, SIGINT, and SIGTERM through daemon shutdown. It pauses immediately and waits for the existing listener and workspace cleanup before exiting. Exit status remains 130 for interruption and 143 for termination.
- The subprocess regression previously saw direct signal termination. It now verifies graceful exit status, removal of the owner socket, and immediate restart on the original port for both signals. A separate pseudo-terminal smoke test sent a real Ctrl-C input byte and verified exit 130 and both listeners released. `npm test` (49/49) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Native app and tunnel shutdown remain unverified.

### Drain accepted HTTP handlers before closing durable state

- 2026-11-28 · partial S05/S06/S16/R06/R07/T05/T06/T26 · `feature/chatlocal-v1`, baseline `57fa2fe`. Shutdown closes client sockets, then waits for accepted HTTP handlers and native workspace operations before closing SQLite and releasing the daemon lease. Owner selections still awaiting filesystem validation are canceled on shutdown or disconnect. Token requests keep their admission slot until the provider handler settles.
- The loopback regression starts an OAuth form upload, holds the provider callback after its socket closes, and verifies that a second daemon is denied the lease until the callback settles. The old implementation finished shutdown early. The native create drain regression also passed. `npm test` (50/50) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Hosted OAuth and native app shutdown remain unverified.

### Verify OAuth recovery after a lost refresh response

- 2026-11-28 · partial S05/S06/R07/T04/T05 · `feature/chatlocal-v1`, baseline `24975e8`. The synthetic loopback test drops the socket before the rotated credentials leave the server. After restart on the original URL, the fixture verifies the rotation persisted. Reusing the old refresh token returns `invalid_grant` and revokes the undelivered replacement access and refresh tokens.
- A new pairing with explicit owner approval restored access on the same URL. The focused test, `npm test` (50/50), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The README describes the recovery. Actual ChatGPT retry and reauthorization behavior remain unverified.

### Cancel OAuth approval while the browser continuation is being saved

- 2026-11-28 · partial S03/S04/S06/S13/T03/T06 · `feature/chatlocal-v1`, baseline `c0cb77b`. Pause and workspace changes now cancel an approval even if its consent is being saved. ChatLocal checks the approval after persistence and before sending the provider's continuation redirect. Cancellation removes the unhanded grant and saved interaction. Previously issued grants retain the normal Pause behavior.
- The loopback fixture holds the response after the provider saves consent, then pauses access. The old behavior returned a 303. The fixed path returns 410 with no redirect, preserves the preexisting grant list, and leaves the saved continuation unable to issue a code. The focused test, `npm test` (50/50), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This checks the local approval-to-browser handoff. Hosted-client behavior remains unverified.

### Cancel a pending OAuth continuation after browser handoff

- 2026-11-28 · partial S03/S04/S06/S13/T03/T06 · `feature/chatlocal-v1`, baseline `3613edc`. A browser continuation remains pending until the OAuth provider issues its code. Pause and workspace changes close pending continuations and revoke their unfinished grants. Existing grants whose codes were already issued retain the normal Pause behavior.
- The authenticated loopback fixture receives the continuation URL, pauses, then follows it. Previously it received an authorization redirect with a code. It now receives HTTP 410 with no redirect, and the prior grant list is unchanged. The same suite verifies refresh of an existing grant while paused. The focused test, `npm test` (50/50), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The new regression covers pausing before the continuation request. Hosted OAuth remains unverified.

### Persist workspace grants at authorization code issuance

- 2026-11-28 · partial S03/S04/S05/S06/T03/T04/T05 · `feature/chatlocal-v1`, baseline `4fa8a8c`. The initial browser handoff saves a short-lived provider grant for the remaining pairing window. ChatLocal persists the workspace grant only after the provider has generated a code for the matching approval and before releasing the browser response. The completed grant keeps the configured lifetime. An abandoned handoff can expire without leaving an active workspace grant.
- The loopback regression previously found an active workspace grant immediately after the first browser redirect. It now verifies that both paused and expired handoffs leave the previous grant list intact and yield no code. The same test exchanges a completed code and exercises durable refresh, revocation, and grant ceilings. `npm test` (50/50) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Abrupt process loss during code delivery and hosted OAuth remain unverified.

### Keep a newer workspace decision when an earlier check finishes late

- 2026-11-28 · partial F18/S07/S08/S20/T07/T08/T10 · `feature/chatlocal-v1`, baseline `e4e4eb7`. Only the latest authenticated workspace selection or clear request can commit its result. An earlier request whose filesystem validation finishes late returns `CONTROL_REJECTED` without changing the remembered folder or access mode.
- The loopback regression holds an earlier selection inside directory validation while the owner clears the workspace. The old request previously returned 204 and restored its selection. It now returns 409, and the clear survives restart. The focused test, `npm test` (50/50), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Native folder-picker behavior remains unverified.

### Recheck the workspace when the owner approves OAuth consent

- 2026-11-28 · partial S04/S06/S08/S13/S20/T03/T06/T08/T10 · `feature/chatlocal-v1`, baseline `c3bfc7e`. The owner approval control rechecks the selected directory's identity before recording consent. If the folder is unavailable, ChatLocal pauses and closes pending pairings. A newer mode or workspace decision takes precedence over an approval still being validated.
- The synthetic OAuth test moved the selected folder and put a symlink at its original path. The same local approval previously returned 204. It now returns `WORKSPACE_UNAVAILABLE`, the browser continuation returns 410, and existing MCP access reports `REMOTE_PAUSED`. Restoring the original folder allows the owner to resume Review. `npm test` (50/50) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The native file helper still verifies containment when tools run.

### Verify Pause during OAuth code generation

- 2026-11-28 · partial S03/S04/S05/S06/T03/T05/T06 · `feature/chatlocal-v1`, baseline `93598b3`. The synthetic loopback fixture holds the provider after it saves a real authorization code but before it can reply. It pauses access, then verifies HTTP 410 without a browser redirect, `invalid_grant` when the fixture tries to exchange the saved code, and an unchanged owner grant list.
- The focused test, `npm test` (50/50), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This covers the in-flight provider callback on the local listener. Hosted OAuth remains unverified.

### Recheck the workspace before OAuth code delivery

- 2026-11-28 · partial S04/S06/S08/S13/S20/T03/T06/T08/T10 · `feature/chatlocal-v1`, baseline `fdd6a85`. After the provider generates a code and before releasing the browser response, ChatLocal reopens the approved workspace and checks the selected directory identity again. If it is unavailable, the unfinished grant and code are canceled. Existing grants retain their separate policy and file guards.
- The loopback fixture moves the workspace after owner approval and browser handoff. The callback previously returned an authorization redirect. It now returns 410 with no redirect or new active grant. `npm test` (50/50) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The native helper still checks containment on each file operation.

### Measure the standalone daemon under authenticated read load

- 2026-11-28 · partial S16/T14/T27/A18 · `feature/chatlocal-v1`, baseline `ace7e95`. `npm run --silent benchmark:daemon -- 90 5 load` paced batches of four OAuth-authorized MCP reads at 250 ms intervals in Review. The SDK client ran outside the measured daemon. The load driver verified every response against the fixture and read again after the timed run.
- On Apple M1 (macOS 26.5.2, Node 26.13.1), the run verified 1,432 reads over 90.003 seconds. Read latency was 36.3 ms median and 112.6 ms p95. Across 19 samples, daemon RSS was 144.9 MB median and 186.9 MB p95. Mean daemon CPU was 15.23% of one core. Five daemon starts had 234 ms median and 348 ms max readiness. `npm test` (51/51) and `git diff --check` passed. This active synthetic run does not measure helper CPU, app and tunnel resources, peak memory between samples, or a long-duration trend. The idle targets apply to the earlier idle runs.

### Reuse MCP validators under load

- 2026-11-28 · partial S16/T14/T27/A18 · `feature/chatlocal-v1`, baseline `f4de685`. The pinned SDK compiles a validator for each newly constructed schema. ChatLocal now builds the nine static input validators once when the MCP file module loads. Tool registrations still use the current request's workspace, grant, policy, and cancellation signal. The benchmark reports JavaScript heap measurements and optionally samples after an idle recovery interval.
- Two runs of `npm run --silent benchmark:daemon -- 30 3 load 15` on Apple M1 (macOS 26.5.2, Node 26.13.1) verified 480 reads each. Daemon RSS p95 fell from 157.0 MB to 102.0 MB, heap p95 from 114.4 MB to 47.3 MB, CPU from 15.28% to 7.06% of one core, and read latency p95 from 79.2 ms to 59.7 ms. After 15 seconds idle, heap use was 62.4 MB before and 26.5 MB after the change, while RSS was 21.3 MB and 26.4 MB respectively. These are short synthetic comparisons without an isolated host or a long-duration trend. `npm test` (51/51) and `git diff --check` passed.

### Accept legacy in-workspace paths for text reads

- 2026-11-28 · partial F01/F02/S08/S09/T08/T17 · `feature/chatlocal-v1`, baseline `f051fc2`. Text reads accept a leading `./` and exact canonical workspace prefixes for compatibility with the original read inputs. ChatLocal strips the accepted prefix before using the existing protected relative lookup. The allowance applies to the two read tools.
- The loopback regression verifies accepted paths and denial for a sibling-prefix path, traversal, a protected filename, and a symlink. Accepted results omit the absolute path. `npm test` (51/51) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Other absolute spellings, including alternate root aliases, remain outside this compatibility behavior.

### Keep search results from bounded directory scans

- 2026-11-28 · partial F07/S08/S09/S16/T08/T17 · `feature/chatlocal-v1`, baseline `a7d093b`. Search now considers approved entries already collected from a directory that hits the native listing cap. It reports `truncated: true` while retaining the existing traversal, depth, file and match limits.
- The authenticated fixture previously ended pagination before returning any matches from a 1,024-child directory. It now returns a continuation and a match from that directory on the next page. The focused regression, `npm test` (51/51), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The scan remains bounded and offsets still describe a live view of the workspace.

### Preserve literal leading BOM characters in text writes

- 2026-11-28 · partial F01/F03/F04/F05/T17 · `feature/chatlocal-v1`, baseline `fe0b1d3`. ChatLocal rejects unmarked output beginning with literal `U+FEFF`, which would otherwise be interpreted as a byte order mark and stripped on read. Explicit `bom: true` marks the encoding separately and preserves the character. Edit previews still use the original file's encoding and marker policy.
- The authenticated regression verifies refusal for an ambiguous create and preview, no partial write when batch preflight encounters the same ambiguity, and exact bytes, hash and readback for an explicitly marked file. `npm test` (51/51) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). In-place edit publication remains open.

### Continue search past paths that exceed traversal bounds

- 2026-11-28 · partial F07/S08/S09/S16/T08/T17 · `feature/chatlocal-v1`, baseline `72ae124`. Search applies the workspace path guard to each recursively discovered entry. An entry beyond the 20-component or 512-byte path limit marks the search as truncated while eligible siblings remain searchable. The global entry, file, match and operation limits still apply.
- The authenticated regression first returned `FILE_UNAVAILABLE` for an over-depth subtree followed by a valid sibling. The full suite now verifies both over-depth and over-length cases, returns the eligible sibling and excludes content beyond the guard. `npm test` (51/51) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).

### Recognize CR line endings in text tools

- 2026-11-28 · partial F01/F05/F07/T17 · `feature/chatlocal-v1`, baseline `8e3371f`. Line reads and search recognize CR, LF, and CRLF. Exact-match previews for consistently CR-terminated files normalize replacement line endings to CR before computing the preview hash.
- The authenticated regression first returned an empty line range for a CR-only fixture. It now checks line selection, search line numbers, preview bytes and hash, and preservation of the source. `npm test` (51/51) passed on Apple M1 (macOS 26.5.2, Node 26.13.1). In-place replacement remains gated.

### Exercise the reviewed-copy workflow in the local demo

- 2026-11-28 · partial F01/F03/F05/F23/T06/T10/T17 · `feature/chatlocal-v1`, baseline `ce80888`. The one-command demo uses a synthetic OAuth grant to read a fixture, reject a stale edit after a local change, preview a fresh edit, save the preview as a new file, verify both files, and revoke the grant.
- The CLI regression first failed because the original demo did a single write and omitted the preview and conflict checks. `npm test` passed 51/51, including approval and denial. `sh scripts/check-loopback-network.sh` passed with off-machine networking denied and its non-loopback control probe rejected. `git diff --check` passed. Environment was Apple M1, macOS 26.5.2, and Node 26.13.1. The demo covers a disposable copy workflow. In-place replacement and live ChatGPT connector checks remain open.

### Discard workspace status superseded by an owner selection

- 2026-11-28 · partial F18/P03 · `feature/chatlocal-v1`, baseline `9c3e633`. The private workspace status route checks whether the owner changed the selection while directory validation was pending. A superseded request returns `409 CONTROL_REJECTED` without a stale path or availability result.
- The authenticated regression first returned 200 with the old selection after the owner cleared it. The test now checks that both a pending selection and a pending status request return 409, that a fresh status shows no selected workspace, and that the clear survives a restart. `npm test` (51/51) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Native status UI remains pending.

### Verify the directory before reporting the current project

- 2026-11-28 · partial F17/S08/T08 · `feature/chatlocal-v1`, baseline `926b01a`. `get_current_project` checks the approved directory through the existing native metadata path before returning its opaque identifier. An unavailable root returns `FILE_UNAVAILABLE`.
- The authorized loopback fixture previously returned the workspace ID after the directory was moved. It now checks a missing root, a replacement directory, and a symlink back to the original. It also verifies that restoring the original directory and resuming Review restores the same ID. `npm test` (51/51) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).

### Verify a concurrent create preserves the winning file

- 2026-11-28 · partial F03/S08/S10/T08/T10/T17 · `feature/chatlocal-v1`, baseline `9f103fe`. A native fixture pauses ChatLocal after staging and publishes an owner file at the intended destination. It asserts a conflict, preserves the owner's inode, mode, modification time and bytes, and verifies cleanup of ChatLocal's stage. The authenticated loopback test also compares the winning client response and its hash to the bytes on disk after two concurrent writes.
- `npm test` (52/52) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This check covers exclusive creation after the destination becomes occupied. Expected-version in-place replacement remains open.

### Report the native size limit for approved file reads

- 2026-11-28 · partial F01/F02/F08/S08/S09/S16/T08/T17 · `feature/chatlocal-v1`, baseline `e5d5c18`. A file above 256 KiB returns `LIMIT_EXCEEDED` after checking the named file, parent, approved root, and private state identities. This applies to single reads, ranges, and per-item batch failures. Protected names and symlinks still return `FILE_UNAVAILABLE`.
- The authenticated regression first returned `FILE_UNAVAILABLE` for an approved oversized file. It now checks the limit response, generic denial for a protected file and symlink, and successful reading of a later small item in the same batch. `npm test` (52/52) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Large-file chunking remains pending.

### Check the expected hash before decoding an edit source

- 2026-11-28 · partial F05/S10/T17 · `feature/chatlocal-v1`, baseline `ce80819`. `edit_file` checks the original bytes against the expected hash before attempting text decoding. A stale edit returns `VERSION_CONFLICT` even when the latest file is binary or malformed text. Matching bytes still have to pass text validation.
- The authorized loopback fixture first returned `INVALID_TEXT_ENCODING` after a local update changed a text file to binary. It now checks both edit call modes with the stale hash, verifies a matching binary hash still returns `INVALID_TEXT_ENCODING`, and checks that the updated bytes remain intact. `npm test` (52/52) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).

### G1 preliminary review evidence

G1 **PASS for enabled standard loopback controls** at `d50b97a` on 2026-11-29. Two independent source reviewers assessed standards and specification compliance. The standards reviewer passed the enabled standard launcher at `860469e` based on source and the recorded tests. The specification reviewer held for in-flight directory identity evidence and passed after reviewing the regression at `d50b97a` and receiving the 58/58 result. The reviewers confirmed that gated publication fits the approved Phase 1 scope. This closes the preliminary local gate for proceeding to Phase 2. F03–F05 and A06/A10 remain open for release.

| Finding | Status |
|---|---|
| S08/S10, canonical root can move between final validation and native publication. The current root-move fixture changes the root before that validation. | Open. The standard launcher refuses publication. Only the synthetic demo and tests can invoke exclusive creation for their original fixture workspace. The release path needs commit-time containment, and F03/F05 in-place replacement stays gated. |
| S01/S14/S17, arbitrary local OAuth metadata could permit provider key retrieval. | Fixed in the local alpha. Registration permits static fields and supported secret or public client methods. Provider outbound HTTP is disabled. |
| S03/S05/S20, legacy OAuth grants lacking exact registration bindings could still authorize. | Fixed in the local alpha. Startup revokes only the unverifiable families and preserves completely bound records. New approval is required for affected clients. |
| S09/T09, browser profile credential and session stores moved into a workspace need basename protection. | Fixed for recognized Chromium and Firefox names and SQLite sidecars using the shared path guard. |
| F23, documented RFC 7009 client revocation endpoint. | Implemented for the loopback alpha using the pinned provider. Local owner revocation remains available. |
| F07, search feedback when oversized files are skipped. | Fixed. Direct oversized search reports `LIMIT_EXCEEDED`. Directory search retains eligible matches and marks the result truncated. |
| S05/S07, the state directory could be under a parent that another local user can replace. | The loader checks canonical ancestors and uses the verified state path for OAuth storage and the private socket. The check is at startup and assumes stable permissions on trusted ancestors. |

The two OAuth regressions first observed acceptance of remote key metadata and retention of a grant without a callback digest. The corrective tests verify startup rejection of unsupported registration, deletion of the grant and its access/refresh/code records, and preservation of a completely bound family. `npm test` passed 54/54, including public and confidential client authorization. `sh scripts/check-loopback-network.sh` passed with off-machine networking denied. `git diff --check` passed. Environment was Apple M1, macOS 26.5.2, and Node 26.13.1. The following entry points cover additional synthetic local behavior.

- 2026-11-28 · partial F07/S09/S16/T09/T17 · baseline `52b0756`. The loopback regressions first observed an empty, complete result for an oversized direct search and readable contents in a synthetic browser store. They now verify direct limit errors, truncated directory results with eligible matches, and denial across reads, metadata, search, listing and creates. Coverage includes SQLite sidecars and a Unicode compatibility spelling. `npm test` (54/54) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The guard recognizes filenames and does not identify a browser database renamed to an unrelated filename. [Chromium profile constants](https://chromium.googlesource.com/chromium/%2B/HEAD/chrome/common/chrome_constants.cc) [Chromium session constants](https://chromium.googlesource.com/chromium/src/%2B/HEAD/components/sessions/core/session_constants.cc) [Mozilla profile files](https://support.mozilla.org/en-US/kb/profiles-where-firefox-stores-user-data)
- 2026-11-28 · partial F23/S05/S06/S16/T05/T06/T14/T18 · baseline `f0e5444`. The red loopback test found missing revocation discovery. The pinned issuer now advertises its revocation endpoint and checks exact client, registered callback binding and resource. The tests verify access and refresh revocation, persistent family deletion, cancellation of an accepted MCP upload, an empty success response for ineligible or repeatedly revoked tokens, failed confidential authentication, and a shared token-request capacity limit. `npm test` (54/54) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Public HTTPS and hosted client behavior remain unverified. [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009.html)
- 2026-11-28 · partial F03–F05/S08/S10/T08/T10/T17 · baseline `2b73004`. The standard entry point now gates both single and batch publication before native staging. The regression first created a file with the standard entry point. It now verifies `PUBLICATION_UNAVAILABLE` for both calls in Edit, an accessible edit preview, an unchanged source, and no created or staged file. Native create and crash tests continue through the synthetic entry point. `npm test` (55/55), `sh scripts/check-loopback-network.sh`, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). This is fail-closed behavior while the publication requirement remains blocked. [Workspace commit boundary](adr/0002-workspace-write-commit.md)
- 2026-11-28 · partial S08/S10/T10 · baseline `ff95c50`. A synthetic fixture confirms that exclusive creation works in the original disposable directory. After a local switch, a new Edit grant reads the alternate fixture but both publication tools return `PUBLICATION_UNAVAILABLE`. The alternate directory and private staging area show no writes. `npm test` (56/56), the focused fixture, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).
- 2026-11-28 · partial P09/P11/S10/T10/T15 · baseline `a79acd5`. Owner status and sanitized diagnostics report `filePublicationEnabled`. It is false in the standard launcher even in Edit, and in the synthetic launcher it is true only in Edit with the original fixture selected. The red tests first observed a missing field. `npm test` (56/56) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).
- 2026-11-28 · partial S08/S10/T08 · baseline `1b21a30`. `node --check scripts/check-apfs-workspace.mjs` and the [APFS check](../scripts/check-apfs-workspace.mjs) passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The check uses approved host access to attach and detach a temporary disk image. It verifies the original APFS read, denies cross-volume creation, and denies reads, listings, metadata, and creation against a replacement directory at the former mount path. It verifies that the stage and replacement folder remain unchanged and removes the image after unmount. This check exercises path replacement between operations. Commit-time containment and races within a native syscall remain open.
- 2026-11-28 · partial S16/T14/T27/A18 · tested `159884a`. `npm run --silent benchmark:daemon -- 600 10 load 60` completed on Apple M1 (macOS 26.5.2, Node 26.13.1). In 600 seconds, 9,544 authenticated fixture reads were verified in batches of up to four every 250 ms. Median/p95 read latency was 15.3/22.4 ms. Over 122 samples the daemon's median/p95 RSS was 99.8/127.2 MB and mean CPU was 6.31% of one core. RSS was 108.3 MB at the end of load and 25.1 MB after 60 seconds idle. Heap used was 48.0 MB at the end of load and 48.2 MB after recovery. The post-idle read passed. Five daemon starts took 217.8 ms median and 342.6 ms max. The sample excludes the SDK driver and native child CPU/RSS, and some development commands ran on the host. This is sustained local read evidence. Hosted traffic, combined app/tunnel resource targets, and the 8-hour and 24-hour soaks remain open.
- 2026-11-28 · partial S05/S07/S17/T05/T07/T15 · baseline `159884a`. The new regression first started a daemon under a non-sticky writable parent. It now verifies rejection before any OAuth or lease database is created, rejects an extended ACL on a parent, and verifies startup plus authenticated control after restoring trusted permissions. The state, registration and owner socket use the same canonical directory. The independent source reviewer confirmed the changes address the different-UID ancestor and alias concern under stable permissions. The check remains path-based and does not establish protection against later owner or administrator permission changes. `npm test` (57/57), `sh scripts/check-loopback-network.sh`, and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1).
- 2026-11-29 · partial S08/S09/T08 · baseline `860469e`. A test-only build of the native helper pauses after capturing bytes, file metadata, or directory entries. The authenticated loopback fixture moves and replaces the approved directory before resuming. It requires native identity-check exit status 1 and a generic error with no payload for reads, hashes, metadata, listing, and search. Both a root move and a nested-directory move are covered. Successful calls after restoring the original directory verify recovery. The focused test, `npm test` (58/58), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The fixture does not cover filesystem changes inside a single kernel operation or file publication.

| Controls | Evidence entry point | Remaining evidence |
|---|---|---|
| S02–S05, S07, S13 / T02–T05, T07 | [Loopback authorization and private control tests](../tests/local-alpha.test.mjs) verify unauthenticated denial, exact pairing approval, redirect/resource/PKCE binding, consent expiry, refresh and client isolation. [State tests](../tests/oauth-store.test.mjs) verify replay-family deletion across restart. [CLI lifecycle tests](../tests/alpha-cli.test.mjs) verify fail-closed startup for corrupt OAuth state. | Actual client and proxy behavior, operator recovery, broader expiry cases. |
| S06, S20 / T06, T10 | [Authorization tests](../tests/local-alpha.test.mjs) verify expiry, refresh replay and a workspace change canceling incomplete uploads. They also verify pause and revocation during native search. [Native create tests](../tests/workspace-create.test.mjs) verify cancellation before commit. [CLI lifecycle tests](../tests/alpha-cli.test.mjs) verify recovery after process loss before and after publication. [Policy tests](../tests/workspace-policy.test.mjs) verify grant and mode ceilings. | Recovery after physical power loss and cancellation during any future long-lived stream or job. |
| S08–S10 / T08–T10, T17 | [Loopback file assertions](../tests/local-alpha.test.mjs) verify bounded reads and creates, protected paths, metadata, encodings, conflict responses and replacement-root denial. [Native create tests](../tests/workspace-create.test.mjs) verify staged-commit identity changes. The [disposable APFS check](../scripts/check-apfs-workspace.mjs) verifies detached-root, replacement-root and cross-volume denial. | Uncontrolled changes during native syscalls, open F03/F05 in-place replacement and nested create requirements. |
| S12, S16, S17 / T14, T15, T18 | [Loopback tests](../tests/local-alpha.test.mjs) verify published instructions, request bounds, grant-specific behavior and redacted diagnostics. [CLI tests](../tests/alpha-cli.test.mjs) verify startup error redaction. The daemon completed a ten-minute authenticated loopback read load with idle recovery. | Egress capture, hosted client behavior and public-edge limits. |
| S01, S18, S19 / T01, T16 | [Pinned lockfile](../package-lock.json) and [CLI lifecycle tests](../tests/alpha-cli.test.mjs) cover local dependency selection and process recovery. | Tunnel ownership/TLS, production packaging, installer/update provenance and independent sign-off. |

Remaining release evidence includes commit-time containment, replacement and nested creation, physical power-loss recovery, egress capture, cancellation during long-lived streaming, complete file-tool parity, and independent release sign-off. No tunnel opened. T20–T23 and installer tests remain NOT RUN.

## Phase 2 evidence

### C0 request-bound command approvals

- 2026-11-29 · partial S13/S16/F28/T11 · baseline `f97060b`. The in-memory queue binds a random request ID to the client, grant, workspace, policy revision, and SHA-256 of the exact command, effective working directory, tool and timeout. Consume checks the binding and changes the state synchronously once. Requests last up to three minutes, capped by grant expiry. A monotonic deadline also expires the request if the system clock moves backward.
- The owner-facing queue returns the full pending action. The client-facing methods return only the request ID, state, and expiry. Tests cover changed inputs, cross-client and cross-workspace access, replay, denial, expiry, revocation, invalid display characters and capacity of 64 total records and eight per client in one process. Restart discards the queue. `node --test tests/command-approvals.test.mjs` passed 3/3. `npm test` (61/61) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The queue has no daemon endpoints or worker yet. Command and job capabilities remain unavailable in the running alpha.
- 2026-11-29 · partial P08/S11–S13/S17/F28/T10/T11 · baseline `2e19432`. The daemon exposes owner-only Run windows for an existing, workspace-scoped Edit grant, capped at 15 minutes. Loopback clients can request foreground command approval and poll their own status. Only the Unix control listener can show the exact action and decide. Switching modes, pausing, workspace changes and grant revocation invalidate the approval window. The audited activity contains no command text. The red loopback test found the tool absent. It now tests the full consent exchange, an unrelated grant, local-only decisions, mode change and revocation. The focused test, `npm test` (62/62), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The runtime records approval only. Command and job execution remain pending.

### C1 native foreground worker

- 2026-11-29 · partial F09/S11/S16/T11 · baseline `35211d7`. The standalone macOS worker opens and checks the approved workspace, enters it by descriptor and runs one shell command with explicit PATH and locale, closed command input, and no inherited application environment. It refuses root or mismatched effective IDs. The supervisor owns a dedicated process group and retains the child identity through group cleanup. Closing the supervisor control pipe requests cancellation. Output is limited to 256 KiB across stdout and stderr after UTF-8 decoding. Detached descendants can survive. The working directory and environment policy do not confine shell access. [Apple process-group signal documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/kill.2)
- `node --test tests/foreground-command.test.mjs` passed 2/2 after building the native helper. The synthetic fixtures verify working directory, scrubbed environment, preserved exit code, replacement-root refusal, output truncation for text and invalid UTF-8, timeout and cancellation, and cleanup of an unfinished same-group child. `npm test` (64/64) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). No MCP tool calls this worker yet. Approval consumption at dispatch, daemon interruption, persistent jobs, and escaped child behavior remain unverified.
- 2026-11-29 · partial P08/F09/F28/S06/S11/S13/S16/S17/T06/T10/T11 · baseline `62396d9`. `execute_command` rechecks the approved workspace and live Run window before consuming the exact approval and starting the native worker. The daemon admits one foreground command at a time and extends the response timeout only after approval consumption. The authenticated regression initially found the execution tool absent. It now checks pending, changed, unrelated and replayed requests, one launch for two concurrent copies, and cancellation of a running synthetic command on grant revocation. The first command crosses the normal 10-second HTTP inactivity interval. The focused loopback test, `npm test` (64/64) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Standard file publication, background jobs, and hosted-client execution remain unverified or gated.

### C1 tracked background job registry

- 2026-11-29 · partial F10–F13/F30/S06/S11/S16/T06/T11 · baseline `461ba7d`. The in-memory registry admits jobs only after the caller's authorization callback accepts, caps running and stopping records at four per client and eight total, and retains up to 64 records. It scopes visibility to the initiating client, OAuth grant and workspace. Output pages retain up to 256 KiB and 128 frames total. The registry exposes `stopping` until the worker reports its actual final outcome and keeps revoked jobs counted until they settle. The registry uses the same native supervisor as foreground execution. The daemon does not expose jobs yet.
- `npm test` (67/67) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The registry tests cover authorization, isolation, cursor progression, caps and cancellation. The native fixture reads output while a synthetic job is active and confirms that the next cursor picks up stderr after completion. Daemon controls, approval retry, shutdown with active jobs, and hosted behavior remain unverified.
- 2026-11-29 · partial F10–F13/F28/F30/S06/S11/S13/S16/S17/T06/T10/T11 · baseline `d8be3d9`. The standard loopback daemon exposes `start_job`, `job_status`, `list_jobs`, and `stop_job`. The owner must explicitly opt in for each Run window and separately approve the exact job. Mode changes, revocation, and shutdown cancel tracked jobs. Closing the original MCP response does not cancel a started job. The private Unix interface exposes metadata and owner cancellation, with command text excluded from activity history.
- The loopback regression first found the owner job toggle absent. It now verifies default denial, invalidation of an old approval after disabling jobs, one-time launch, streaming output via polling, grant isolation for listing/status/stop, owner cancellation after a Review change, and daemon shutdown waiting for the native worker to close. `npm test` (68/68) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Hosted jobs and abrupt daemon-loss behavior remain unverified.

### C2 restricted HTTPS fetch core

- 2026-11-29 · partial F16/S14/S16/T12 · baseline `5c05c45`. The fetch core accepts HTTPS on port 443, validates all resolved addresses, and dials one validated literal address. Each redirect gets fresh validation, including same-host redirects. TLS verification and HTTP authority retain the original hostname. The per-request agent avoids pooled or default proxy connections. Limits are a five-second overall deadline, three redirects, and 256 KiB of identity-encoded UTF-8 text. Private-network exceptions and daemon exposure remain disabled. [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry) [IANA IPv6 registry](https://www.iana.org/assignments/iana-ipv6-special-registry) [Pinned Node HTTP client implementation](https://github.com/nodejs/node/blob/v26.13.1/lib/_http_client.js)
- `npm test` (73/73) and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). Synthetic resolver and socket fixtures verify denied inputs, mixed DNS, address and hostname passed to TLS, hostname certificate checks, redirect revalidation and caps, payload bounds, timeout, and cancellation. No fixture contacted a real host. A real TLS handshake, production DNS behavior, owner opt-in, and daemon request limits remain unverified.
- 2026-11-29 · partial F16/S06/S14/S16/S17/T12/T14/T15 · baseline `d171cbc`. `fetch_url` is now wired through the same dispatcher. A local owner must explicitly enable it for one approved grant. The daemon admits one fetch at a time and cancels it when the owner disables fetch. Current interface addresses are also denied. The authenticated regression first found the tool absent. It now verifies default denial, owner-only control, grant isolation, no request on a denied destination, one active request, cancellation, and clearing the setting on pause. A live loopback TLS fixture with an ephemeral certificate verifies the expected hostname and rejects an alternate host. The fixture substitutes only the TCP route and trust anchor, with certificate verification enabled. Production DNS and Internet routing were not exercised.
- `npm test` passed 75/75 on Apple M1 (macOS 26.5.2, Node 26.13.1). Focused fetch and daemon tests, `sh scripts/check-loopback-network.sh`, and `git diff --check` also passed. The network-denied demo leaves fetch disabled and proves the existing approval and file workflow still works within loopback.

### C3 read-only Git format readers

- 2026-11-29 · partial F14/F15/S09/S15/S16/T13/T17 · baseline `fb4d98a`. The in-process readers decode checksummed Git index versions 2–4, including compressed paths, staged conflict entries and SHA-1/SHA-256 object IDs. They omit protected or undecodable workspace paths. The loose-object reader bounds input and decompression, verifies the object ID, and checks the declared type and size. Malformed inputs and required extensions such as split or sparse indexes fail closed. The readers launch no programs and take no repository configuration. [Git index format](https://git-scm.com/docs/gitformat-index) [Git loose-object source](https://github.com/git/git/blob/master/object-file.c)
- The test suite uses Apple Git 2.39.5 only to generate expected indexes in a disposable repository with global and system configuration disabled. Unit tests compare v2 and v4, including a multi-byte prefix change, check object digests against their contents, and cover corruption, protected names, and resource limits. The focused tests (6/6), `npm test` (81/81), and `git diff --check` passed on Apple M1 (macOS 26.5.2, Node 26.13.1). The repository access layer, packed objects, and MCP endpoints remain pending.

## Update template
Date / agent / branch / commit / phase / requirement IDs / files changed / commands and results / exact environment / failed or blocked tests / residual risks / ADR or owner decision / independent review status. Attach only redacted evidence. Mark each gate PASS, FAIL, BLOCKED or NOT RUN. A documentation commit is not implementation evidence.
