# Browser edition

ArborExplorer can run entirely inside a web browser. The C++ ArborEnum engine
and XGBoost warm start are compiled to WebAssembly. Classification, regression,
logistic loss, live tree queries, completion and analysis run on the visitor's
computer. The host serves static files; it does not train models or receive CSVs.
No Windows or Apple developer certificate, executable, installer, Python or Node
installation is required by visitors.

## Open

Open the deployed site's `index.html` in a current Chrome, Edge, Firefox or Safari.
Browsers with Memory64 support automatically use the 16 GB engine. Older
browsers use the compatible 4 GB engine. Both run all computation locally.
The first visit downloads and caches the application. Later visits can work
offline while the browser retains that cache. Refreshing or closing the tab ends
its computation; the current training session is not saved across reloads.

The downloadable ZIP is a **static website bundle**. It must be served over
HTTPS (or localhost for development). Double-clicking its HTML through `file://`
does not work: browser threads require a secure, isolated page. This is not a
desktop executable and produces no unsigned-executable launch prompt.

## Host

Upload the contents of `dist/browser/` to any HTTPS static host, including GitHub
Pages. There is no Render process, container or per-session server memory limit.
Normal static-host bandwidth and storage limits still apply.

The included service worker supplies the COOP/COEP isolation headers needed for
WebAssembly threads, including on GitHub Pages. Hosts that accept `_headers`
can apply those headers directly. Keep all generated files together, at the same
origin and under the same path. Subdirectory hosting is supported.

The service worker caches only the generated app assets. It does not cache CSVs,
datasets or model sessions. There is no API server, telemetry or external CDN.
An updated application waits until existing tabs close before activating so that
an open tab cannot mix versions of the JavaScript and WebAssembly engine.

## Build

Maintainers need Node.js 22.12+, npm, CMake and Emscripten **4.0.23** with its SDK
environment activated. Visitors need none of these tools.

```sh
node scripts/build-browser.mjs
```

Output: `dist/browser/` and `dist/ArborExplorer-browser.zip`, including both memory
variants. The build uses the
repository's pinned XGBoost 3.1.3 sources and the same native session and query
implementations as the desktop application.

The `Browser edition` GitHub Actions workflow builds and tests the website.
The `Publish browser website` workflow publishes its successful main-branch
packages to GitHub Pages. It can also publish an existing successful build
without rebuilding the engines. First select **GitHub Actions** as the
repository's Pages source in Settings → Pages; this one-time setting requires
repository administration access. Later successful main-branch builds publish
automatically.

For a local preview, run `python3 -m http.server 8000 --directory dist/browser`
and open `http://localhost:8000/`. This command is only for developers previewing
the site; users open its hosted link.

## Limits

Each tab has its own engine and dataset. CPU, RAM, battery and browser tab limits
belong to that visitor's device. The browser engine grows its memory on demand
up to 16 GB with Memory64, or 4 GB in the compatibility build. It does not reserve
16 GB of physical RAM at startup. There is no default search memory cap (`-1`);
an optional cooperative limit can be set up to the selected engine's ceiling. The
browser may run out of memory earlier depending on the device and other tabs.
These limits are not a guarantee against out-of-memory errors during dataset
preparation or analysis. Large datasets may work better in
the desktop edition. Browser privacy settings must allow this site's service
worker and shared memory. To force the compatibility build for troubleshooting,
add `?memory=32` to the start page's URL.

Memory64 is supported by Chrome/Edge 133+, Firefox 134+, and recent Safari
versions. The feature check uses the browser's actual WebAssembly support rather
than its name or version. A 16 GB capacity setting does not guarantee that a
particular device or browser will allow the application to use that much RAM.
