/**
 * Set up the auto-sync worker's Python virtualenv and dependencies.
 *
 *   deno task setup-sync
 *
 * Idempotent: creates sync/worker/.venv if missing and (re)installs the
 * requirements pinned in sync/worker/requirements.txt. Uses the same Python
 * auto-detection as the backend, so the Windows Store "python" stub is skipped.
 */

import * as path from "@std/path";
import { resolvePython } from "../backend/tools.ts";

const repoRoot = path.dirname(path.dirname(path.fromFileUrl(import.meta.url)));
const workerDir = path.join(repoRoot, "sync", "worker");
const venvDir = path.join(workerDir, ".venv");
const isWindows = Deno.build.os === "windows";
const venvPython = path.join(venvDir, isWindows ? "Scripts/python.exe" : "bin/python");

async function exists(p: string): Promise<boolean> {
    try {
        await Deno.stat(p);
        return true;
    } catch {
        return false;
    }
}

async function run(args: string[]): Promise<void> {
    console.log(`$ ${args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`);
    const { code } = await new Deno.Command(args[0], { args: args.slice(1) }).output();
    if (code !== 0) {
        throw new Error(`Command failed (${code}): ${args.join(" ")}`);
    }
}

const basePython = await resolvePython();
console.log(`Using Python: ${basePython}`);

if (!(await exists(venvPython))) {
    console.log(`Creating virtualenv at ${venvDir}`);
    await run([basePython, "-m", "venv", venvDir]);
}

await run([venvPython, "-m", "pip", "install", "--quiet", "--upgrade", "pip"]);
await run([
    venvPython,
    "-m",
    "pip",
    "install",
    "-r",
    path.join(workerDir, "requirements.txt"),
]);

console.log("Sync worker is ready.");
