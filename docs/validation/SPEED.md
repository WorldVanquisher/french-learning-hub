# First open on a phone: bytes, requests and a 4G estimate (W2E-001/002)

Measured on 2026-12-31 on the working tree based on commit `5bd40411442a` (v1.4.1
line), before and after the W2E-002 change (the larger workbench sections
deferred, the public demo left out of the workbench build). Node 22.23.5,
Go 1.26.5, Vite 5.4.21.

## How it was measured

- `vite build` of `web/` (the workbench build, no `VITE_FLH_PUBLIC_DEMO`).
- A small Go program served that build through the real
  `NewWorkbenchHandler` (in-process `httptest`, no network, no server
  started) and acted as a browser with an empty cache: `GET /` with
  Chromium's `Accept-Encoding: gzip, deflate, br, zstd`, then every
  `/assets/` file `index.html` names (needed before the first screen can run),
  then every chunk the scripts import dynamically (fetched later). "Wire" is the
  response body as sent (gzip where the handler compresses), "decoded" the file
  itself. A second open sends `If-Modified-Since` for `/`; the assets are marked
  `immutable` and are not requested again.
- Seconds are a **model, not a browser measurement**: one round trip for
  `index.html`, one for its assets in parallel, and all bytes sharing a
  9 Mbps downlink with 170 ms round trips. It leaves out TCP/TLS setup,
  script parse and compile, and the first screen's API calls. No Chromium
  could be run for this measurement; a throttled Chromium run is still to do.

## Results

| | Before | After |
| --- | ---: | ---: |
| Requests before the first screen can run | 3 | 3 |
| Bytes on the wire before the first screen | 398,021 | 237,181 |
| Decoded bytes before the first screen (HTML + JS + CSS) | 1,531,135 | 868,088 |
| Entry script, wire (gzip) | 381,145 | 222,152 |
| Entry script, decoded | 1,449,219 | 799,178 |
| Stylesheet, wire (gzip) / decoded | 13,873 / 78,913 | 12,026 / 65,907 |
| Model: until the entry script has arrived (9 Mbps, 170 ms) | 0.69 s | 0.55 s |
| Files fetched later | 3 (on use) | 23 prefetched when idle (177,654 B wire) + 3 on use (19,800 B wire) |
| Second open: requests / bytes | 1 (`/` → 304) / 0 | 1 (`/` → 304) / 0 |
| Model: second open, until the entry script is available | 0.17 s | 0.17 s |

The script the phone has to parse and compile before anything is shown shrank
from 1,449,219 to 799,178 bytes (−45 %). How many seconds that saves on a
phone's CPU was not measured.

The stylesheet after the change is the stylesheet before it with the public
demo's rules removed. Every removed rule is scoped to `.demo-app`, which only the
public demo renders. `index.html` differs only in the two hashed file names.

## What was already in place (base)

- Content-hashed `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`;
  `index.html`: `no-cache` (revalidated, 304 when unchanged).
- Hashed `.js`, `.css`, `.svg` and `.json` assets are sent gzip-compressed
  (best compression, compressed once in memory) with `Vary: Accept-Encoding`.

## What is left in the entry script

The remaining 799,178 decoded bytes are mostly the two message catalogs (English
and 简体中文) and React DOM. The 简体中文 catalog on demand, as the public demo
already loads it, would take the bytes before the first screen to 157,958 on the
wire and 589,603 decoded (same measurement). That changes when the Chinese text
becomes available, so it is left to the owner. Brotli (quality 11) would make the
new entry script 176,518 bytes instead of 219,830 (gzip level 9), but it needs
precompressed files or a dependency.
