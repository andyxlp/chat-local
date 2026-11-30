# ADR 0003 Keep the pinned MCP TypeScript SDK v2

Accepted 2026-11-29 for the loopback development alpha. Tested application baseline `b583fa7ce88d9779e51f5d68972dc35d1585745a`.

## Decision

Keep official `@modelcontextprotocol/server@2.4.0`, `@modelcontextprotocol/node@2.1.2`, and dev-only `@modelcontextprotocol/client@2.4.0`. The npm `latest` tags matched all three pins. The bounded check found no reason to replace the transport or change the lockfile. ChatLocal retains its separate `oidc-provider` issuer and checks the bearer grant and workspace policy before dispatch on each request. [Upstream 2.4.0 release](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.4.0)

## Compatibility evidence

| Area | Local result |
|---|---|
| 2026-era MCP | The official client negotiated `2026-07-28` over loopback HTTP, enumerated the registered tool and read its fixture. The client acquired no session ID. |
| 2025-era MCP | Raw Streamable HTTP with `2025-11-25` initialized and ran the fixture tool without a session ID. The daemon integration also exercised this revision with an issued OAuth bearer. |
| Authentication and isolation | The integration exercised exact resource binding, local consent, token refresh/rotation and revocation. The harness rejected an unauthenticated request carrying a synthetic session ID. The handler uses a fresh server per request with stateless legacy compatibility. |
| Cancellation | Integration coverage checks disconnect and daemon shutdown for admitted work, and pause, expiry or revocation for grant-bound work. Approved jobs have separate scoped cancellation. These results cover the tested daemon lifecycle. |

The scope is the pinned 2026 SDK client and synthetic 2025 HTTP requests. Actual ChatGPT, earlier 2025 revisions, stateful transports, and hosted reconnect behavior remain unverified. See [harness tests](../../tests/mcp-harness.test.mjs) and [daemon tests](../../tests/local-alpha.test.mjs).

## Security and footprint

- Server 2.4.0 is past the published fixes for shared response routing and validation memory pressure (2.3.0). The server and Node adapter are past the 2.1.0 HTTP body and batch limit fixes. ChatLocal sets a 2 MiB request cap at both layers and gates requests ahead of tool dispatch. [Response routing](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-jm63-cq47-j5jp) · [Validation limits](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-46jr-4wx8-v453) · [Transport limits](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-f897-62hf-6gxq)
- The server pin is past the wrong-audience middleware fix (2.3.0). ChatLocal checks token resource binding through its issuer. Client 2.4.0 is past the authorization-server binding and cross-origin redirect fixes (2.2.0 and 2.3.0). The experimental task ownership advisory applies to the v1 monolith. ChatLocal manages its jobs through local grant policy. [Bearer audience](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-rvq5-wwqv-78pq) · [OAuth client binding](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-6qxp-vccf-f47h) · [Redirects](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-6prh-2h8m-c8cw) · [Task ownership](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-22jm-h49p-29qw)
- `npm audit --ignore-scripts --cache .local/npm-cache --json` reported zero known vulnerabilities across 56 dependency entries. On the test Mac, `du -sk` measured 31,028 KiB for installed `node_modules` and 16,092 KiB for the MCP package namespace, which includes the dev client and excludes SDK transitive dependencies outside that namespace. The earlier sustained-load result at `159884a` measured the daemon as a whole. SDK-only RSS and packaged size were unmeasured. [Delivery evidence](../DELIVERY_STATUS.md)
