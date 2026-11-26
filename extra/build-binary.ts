import childProcess from "node:child_process";

const OUTPUT = "TabSync.exe";

buildWindows();

export function buildWindows() {
    const args = [
        "compile",
        "--include",
        "./dist",
        "--include",
        "./deno.jsonc",
        "--include",
        "./extra",
        // This worker runs in a worker thread. Deno compile only embeds
        // statically-imported modules, so the worker must be included explicitly.
        "--include",
        "./backend/separate_worker.ts",
        // Python helpers. They are extracted to data/worker/ on first run,
        // because child processes cannot read files embedded in the executable.
        "--include",
        "./sync/worker/analyze.py",
        "--include",
        "./sync/worker/spotify_search.py",
        "--include",
        "./sync/worker/validate.py",
        "--include",
        "./sync/worker/requirements.txt",
        "--allow-all",
        "--output",
        OUTPUT,
        "--node-modules-dir=none",
        "--target",
        "x86_64-pc-windows-msvc",
        "--icon",
        "./frontend/public/favicon.ico",
        "./backend/entry.ts",
    ];

    const result = childProcess.spawnSync("deno", args, { stdio: "inherit" });
    if (result.status !== 0) {
        console.error("deno compile failed");
        Deno.exit(result.status ?? 1);
    }

    // `deno compile` produces a console application, so double-clicking leaves a
    // black window behind the browser. Flip the PE subsystem to GUI (2) so it
    // behaves like a normal desktop app. Set TABSYSYNC_CONSOLE=1 to keep the
    // console window for debugging.
    if (Deno.env.get("TABSYSYNC_CONSOLE") !== "1") {
        patchSubsystemToGui(OUTPUT);
    }

    console.log(`Built ${OUTPUT}`);
}

function patchSubsystemToGui(exePath: string) {
    const bytes = Deno.readFileSync(exePath);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const peOffset = view.getInt32(0x3c, true);
    const subsystemOffset = peOffset + 0x5c; // PE signature + optional header offset
    if (subsystemOffset + 2 > bytes.byteLength) {
        throw new Error("Unexpected executable layout; could not patch subsystem");
    }
    const current = view.getUint16(subsystemOffset, true);
    if (current === 2) {
        return;
    }
    view.setUint16(subsystemOffset, 2, true);
    Deno.writeFileSync(exePath, bytes);
    console.log(`Patched ${exePath}: subsystem ${current} -> 2 (GUI, no console window)`);
}
