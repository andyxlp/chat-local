# Development runtime and trust boundaries

Accepted for the Phase 0 harness on 2026-11-27.

- Pin Node 26.13.1 and npm lockfile dependencies. The MCP server and client are 2.4.0 and the Node adapter is 2.1.2. Use the built-in test runner. Apple Silicon is the v1 target. Verify the packaged app and runtime on real devices before declaring a minimum supported macOS version.
- Exercise modern and 2025-11-25 Streamable HTTP via the official SDK. The legacy test uses the SDK’s stateless compatibility path. Add sessionful compatibility only if actual ChatGPT testing needs it. Keep authentication ahead of the protocol handler for every supported mode.
- Keep the native/local control interface separate from the MCP listener. Only local authenticated control may approve pairings, grants, scope changes or elevated operations. The relay forwards only to the MCP port. Treat cloud clients and all requested file data as untrusted inputs.
- Begin Phase 1 with configured client registrations, an exact configured resource URL, and a vetted OAuth library. Evaluate `oidc-provider` with a transactional adapter and local approval interaction. Reject the candidate if required resource binding, code consumption or durable refresh-family revocation cannot be demonstrated. The harness uses a process-scoped synthetic token and reads one generated file.
- For workspace tools, prove descriptor-relative path traversal and commits with a macOS native primitive before enabling filesystem access. Require root identity checks, rejection of symlinks and unsupported file types, and tests for races and hardlinks. Use the policy dispatcher to bind operations to the current workspace and grant.
- Prefer Tailscale Funnel, with named Cloudflare as a conditional alternative. Advance to a single owned adapter after local security gates. The first installer is owner-only. Use 9router solely as background-tray UX inspiration.

Sources: [Node release schedule](https://github.com/nodejs/Release/blob/main/schedule.json), [MCP SDK releases](https://github.com/modelcontextprotocol/typescript-sdk/releases), [ChatGPT custom MCP](https://developers.openai.com/api/docs/guides/custom-mcp-server), [OAuth requirements](https://developers.openai.com/plugins/build/auth), [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel).
