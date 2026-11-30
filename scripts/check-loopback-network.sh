#!/bin/sh
set -eu

runtime=$(command -v node)
profile='(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind (local unix-socket (path-regex #"^(/private)?/tmp/chatlocal-demo-[A-Za-z0-9]+/state/control[.]sock$")))
(allow network-outbound (remote unix-socket (path-regex #"^(/private)?/tmp/chatlocal-demo-[A-Za-z0-9]+/state/control[.]sock$")))'

/usr/bin/sandbox-exec -p "$profile" "$runtime" --input-type=module -e '
  import assert from "node:assert/strict";
  import { connect } from "node:net";
  import { once } from "node:events";
  const socket = connect({ host: "192.0.2.1", port: 443, signal: AbortSignal.timeout(2000) });
  await assert.rejects(once(socket, "connect"), error => ["EPERM", "EACCES"].includes(error.code));
  console.log("Sandbox denied the non-loopback control probe.");
'

demo_output=$(printf '%s\n' approve | /usr/bin/sandbox-exec -p "$profile" "$runtime" scripts/alpha-demo.mjs)
printf '%s\n' "$demo_output"
case "$demo_output" in
  *'Grant revoked'*'Demo passed'*) ;;
  *) exit 1 ;;
esac
