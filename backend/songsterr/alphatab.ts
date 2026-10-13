// Re-export alphaTab as a module namespace so callers can use the idiomatic
// `import * as alphaTab from "./alphatab.ts"` form (both value and type
// access). The `window-shim` import must stay first so it runs before
// alphaTab's module body evaluates (Deno evaluates sibling imports in source
// order).
import "./window-shim.ts";
export * from "npm:@coderline/alphatab@1.8.4";
