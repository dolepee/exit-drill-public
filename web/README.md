# Exit Drill web

For a static-only preview, run `node web/stage.mjs` and serve `dist/` (for example, `python3 -m http.server --directory dist 8754`). It includes the editable October historical replay, the separate verified route snapshot, and methodology. URL query parameters preserve size, loss limit, and fee assumption.

The live check expects a same-origin `GET /api/check?mint=…&size=5000&lossBps=500`. A static preview has no API and intentionally says “Live check unavailable.” It must never display recorded outputs as live data.

For local integration run `node web/serve.mjs`. It binds to loopback by default. Set `EXIT_DRILL_API_MODULE` to a module path relative to `web/serve.mjs` that exports `checkExit({ mint, size, lossBps })`. Keep credentials in the server environment.

After the live backend is present, run `EXIT_DRILL_API_MODULE=./adapters/node-live.mjs node web/serve.mjs` for the live checker on the same origin.
