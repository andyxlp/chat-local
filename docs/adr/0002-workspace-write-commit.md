# Workspace write commit boundary

Status is applied to the synthetic loopback demo and automated fixtures. The standard launcher gates publication pending commit-time containment review. General in-place replacement and nested creation remain open under F03/F05 and S08/S10.

## Required behavior

An in-place edit must verify the expected content hash and publish the new content atomically. If another writer changes the destination before publication, the operation must leave the intervening content intact and report a conflict. The approved workspace and protected-path requirements apply through commit. An owner may have ordinary editors, sync clients, and other local writers active in the same workspace.

## Current implementation

For a new file at the approved workspace root, the helper stages and flushes content on the same volume. The daemon checks cancellation and expiry before allowing commit. The helper then verifies directory identity and uses `RENAME_EXCL` for publication. A destination that already exists causes a conflict. After publication the helper syncs both directories and requests a macOS `F_FULLFSYNC` on the file descriptor. A failed flush reports `OUTCOME_UNKNOWN` and leaves the published file in place. The local tests cover concurrent creation, staged cancellation, root or state replacement, and an occupied symlink. [Apple fsync documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/fsync.2) [Native create tests](../../tests/workspace-create.test.mjs)

For an existing file, the tools verify the expected hash and reject a stale hash with `VERSION_CONFLICT`. The edit tool can return the exact proposed text and resulting hash for a preview. An attempted in-place commit with a matching hash returns `REPLACEMENT_UNAVAILABLE`. A preview can be saved as a separate root-level file through the exclusive-create path. [Tool contract and examples](../../README.md)

## Primitive constraints

- The documented `renameatx_np` flags allow exclusive publication or atomic swapping. They do not make the rename conditional on an expected destination version. A separate stat or hash check leaves a gap before rename. Swapping and inspecting afterward would already have changed a destination that might have conflicted. [Apple XNU rename documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2)
- File locks are advisory. Foundation file coordination is designed for participating processes and registered file presenters. Neither establishes an expected-version commit against ordinary uncoordinated writers. [Apple XNU file-lock documentation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/flock.2) [Apple Foundation file coordination](https://developer.apple.com/documentation/foundation/nsfilecoordinator)
- Pathname containment flags address path lookup. The local nested-rename probe confirms that one macOS build accepts the flags, while concurrent parent movement remains unverified. [Development evidence](../DELIVERY_STATUS.md) [Apple XNU rename implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/vfs/vfs_syscalls.c)

Enable in-place commit only after a supported design proves expected-version publication and handles path identity, cancellation, concurrency, and recovery on the supported filesystems. Record the implementation and actual macOS evidence for independent review. A design that requires cooperative writers or separate managed storage would change the workspace contract and needs an explicit owner decision.
