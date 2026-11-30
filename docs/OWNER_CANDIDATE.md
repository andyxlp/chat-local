# ChatLocal Mac candidate

The Apple Silicon owner build is a local, ad-hoc signed `ChatLocal.app`. It bundles the pinned Node runtime, the native file helper, locked dependencies and the Swift/AppKit companion. It uses the installed official Tailscale CLI for hosted setup. The local rehearsal needs neither Tailscale nor a ChatGPT account.

## Local owner validation

1. Open **ChatLocal.app**. Click **Create Test Folder**, then **Select Folder** in the picker.
2. Click **Start Local Rehearsal**. Wait for the synthetic request, then click **Approve Matching Request** once. Look for **Verified read**. The local fixture client checked the returned bytes of `sample.txt` through MCP.
3. Click **Close to Menu Bar**. From the **ChatLocal** status item, choose **Pause**, then **Resume**. Open the window from that same menu to see Review access. Choose **Quit ChatLocal** from the menu.

## Hosted setup after review

For the first authorized hosted test, select the generated test folder. Click **Start ChatGPT Connection** and follow the in-app Tailscale and OAuth instructions. If the hostname lacks HTTPS or the Funnel capability, complete the official provider step and retry from ChatLocal. Inspect the exact endpoint, selected folder and shutdown procedure with the reviewer before activating a public route.

Keep the connector in Review. Confirm the displayed ChatGPT callback matches the app's registered callback. Copy the client ID and secret using the app buttons, then paste them directly into ChatGPT. Match the browser request to the native approval panel and approve once. Continue in the browser. Use **Copy Test Prompt** to request the fixture read. Pause or quit from ChatLocal to close file access and the owned foreground route. Use **Revoke Access** when ending the controlled trial.

The local rehearsal is verified with a synthetic client. The final candidate has yet to complete a hosted ChatGPT connection, an active Funnel measurement, signed distribution or notarization.

## Rebuild and browser check

From the repo root on Apple Silicon, use `node scripts/build-macos.mjs PATH_TO_PINNED_NODE_DISTRIBUTION` with the pinned Node version installed. The default build output is under `~/Downloads/ChatLocal Candidate`.

`node scripts/browser-pairing.mjs` runs installed Chrome with an isolated temporary profile and a pinned synthetic localhost certificate. It records methods, state labels and status codes without OAuth credentials, browser URLs or fixture contents. No public service is involved.
