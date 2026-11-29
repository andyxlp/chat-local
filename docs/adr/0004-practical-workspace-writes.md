# ADR 0004 Practical workspace writes

Accepted for the M1 loopback alpha. Supersedes the publication gate and absolute compare-and-replace requirement in [ADR 0002](0002-workspace-write-commit.md).

## Contract

An approved write-capable OAuth grant and local Edit mode permit bounded text publication into an approved workspace on the same volume as private staging. Nested targets require existing parent directories. ChatLocal validates each path, rejects protected names and symlinks, and checks root and parent identities at commit. The native helper publishes relative to the approved root descriptor with a no-symlink rename. Creates are exclusive. Replacement requires the expected SHA-256 and a fresh, stable read of a regular, singly linked destination immediately before atomic rename. A workspace directory lock serializes publication across cooperating ChatLocal helpers. Replacement preserves the destination group and ordinary read/write mode bits and rejects files that have extended ACLs, file flags, executable or special mode bits, lack owner write permission, or have extended attributes other than OS-managed provenance. The newly published inode has its own timestamps and system-assigned provenance.

ChatLocal flushes staged data, records stage identity for recovery, and obtains a separate commit signal after cancellation and authorization checks. Recovery removes only recorded staging entries whose identities still match. A hard stop before registration can leave an empty owner-private staging entry. Recovery never replays a write. Once commit is authorized, cancellation cannot retract publication. If the result or durability is uncertain, re-read the target and compare its hash before retrying. Batched writes commit each file independently.

## Concurrency boundary

An ordinary editor or sync process can bypass the advisory lock. Changes visible at the final check cause a conflict. A local write or namespace change in the interval between final checks and rename can still win or be overwritten. The approved root descriptor remains tied to the same inode if a local process moves it during that interval. Leave workspace moves, permission changes and edits to the same file until publication finishes when lost updates matter.

The remote boundary still rejects symlinks and traversal at the kernel publication lookup. A remote file tool cannot move directories or bypass the grant, path policy, or hash requirement. Locally approved shell commands operate with the owner's OS permissions and can bypass filesystem coordination. This decision assumes a trusted local account and does not authorize public exposure.
