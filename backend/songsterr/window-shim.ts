// Deno 2 exposes a global `Window` class where `globalThis instanceof Window`
// is `true`. alphaTab uses that as its "browser UI thread" sniff, which routes
// its import-time init down a path that touches `window.devicePixelRatio` and
// DOM globals (`Element`, `Document`, …) that don't exist server-side.
//
// Clearing `Window` makes alphaTab fall through to its `process`-based NodeJs
// detection, which is exactly what we want for score building / GP7 export.
//
// This module must be imported before anything that imports alphaTab. In the
// alphaTab re-export module it is declared as the first import so Deno
// evaluates it first.
(globalThis as { Window?: unknown }).Window = undefined;
