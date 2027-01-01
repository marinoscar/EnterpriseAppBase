---
"@marinoscar/platform-infra": minor
---

Add an opt-in for WebAssembly to the default Content Security Policy (#1252). An app that adds `infra/nginx/app.d/csp/wasm-unsafe-eval.conf` holding `default 1;` gets `'wasm-unsafe-eval'` in `script-src`, which allows WebAssembly compilation only: no JavaScript eval, no inline script, no other origin. Any other value adds nothing, so it is a switch and not a general `script-src` hook; with no file the header is byte-identical and `/api/docs` is unchanged. `sync` creates an inert `wasm-unsafe-eval.conf.example`. Run `npm run platform:infra:sync` to refresh `csp.conf` and `csp.dev.conf`.
