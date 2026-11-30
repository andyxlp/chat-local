# ChatLocal Mac candidate

The Apple Silicon owner build is a local, ad-hoc signed `ChatLocal.app`. It bundles the pinned Node runtime, the native file helper, locked dependencies and the Swift/AppKit companion. It uses the installed official Tailscale CLI for hosted setup. The local rehearsal needs neither Tailscale nor a ChatGPT account.

## Local owner validation

1. Open **ChatLocal.app**. Click **Create Test Folder**, then **Select Folder** in the picker.
2. Click **Start Local Rehearsal**. Wait for the synthetic request, then click **Approve Matching Request** once. Look for **Verified read**. The local fixture client checked the returned bytes of `sample.txt` through MCP.
3. Click **Close to Menu Bar**. From the **ChatLocal** status item, choose **Pause**, then **Resume**. Open the window from that same menu to see Review access. Choose **Quit ChatLocal** from the menu.

## Hosted setup after review

With ChatLocal Off, click **Check Connection Readiness** to check Tailscale sign-in, HTTPS certificate eligibility, Funnel permission and port 443. This check uses local status commands and leaves public access off.

For the first authorized hosted test, select the generated test folder. Click **Start ChatGPT Connection** and follow the in-app Tailscale and OAuth instructions. If the hostname lacks HTTPS or the Funnel capability, complete the official provider step and retry from ChatLocal. Inspect the exact endpoint, selected folder and shutdown procedure with the reviewer before activating a public route.

1. Keep the connector in Review. Open the existing plugin’s settings and compare the server URL, client ID, exact callback, `client_secret_post`, and base scope `workspace` with ChatLocal. Update the existing plugin with the app’s **Copy Client ID** and **Copy Client Secret** values if they differ. Paste the secret directly into ChatGPT. If the workspace offers no supported way to change the existing settings, stop before connecting and record that blocker.
2. Verify public TLS, unauthenticated MCP `401`, and `200` on both OAuth metadata endpoints before clicking **Connect**. Keep the route running through discovery and pairing. Match the fresh browser request to the native approval panel, approve once, then continue in the browser.
3. Use **Copy Test Prompt** to request the fixture read. Compare the actual tool result with `ChatLocal candidate test file.` and its trailing newline where visible. **Hosted read observed** is an activity signal. The exact text comparison is part of the trial.
4. Try a new read while paused, then resume and repeat the read through the same plugin. Pause stops the owned route and closes file access. Resume reopens the route on the same endpoint. Revoke access, then Stop or Quit, and verify the owned route is absent. Record which checks passed.

The local rehearsal is verified with a synthetic client. The final candidate has yet to complete a hosted ChatGPT connection, an active Funnel measurement, signed distribution or notarization.

## Rebuild and browser check

From the repo root on Apple Silicon, use `node scripts/build-macos.mjs PATH_TO_PINNED_NODE_DISTRIBUTION` with the pinned Node version installed. The default build output is under `~/Downloads/ChatLocal Candidate`.

`node scripts/browser-pairing.mjs` runs installed Chrome with an isolated temporary profile and a pinned synthetic localhost certificate. It records methods, state labels and status codes without OAuth credentials, browser URLs or fixture contents. No public service is involved.
