/**
 * Entry point for compiled builds (`TabSync.exe`).
 *
 * Kept intentionally small: it imports only `util.ts` (no database or KV) so a
 * second launch can detect the already-running server and hand off to the
 * browser before touching the data directory.
 */
import { getWorkerScriptDir, port, showFatalError, start, startTrayIcon } from "./util.ts";

async function isPortInUse(port: number): Promise<boolean> {
    try {
        const connection = await Deno.connect({ hostname: "127.0.0.1", port });
        connection.close();
        return true;
    } catch {
        return false;
    }
}

async function run() {
    if (Deno.build.standalone && await isPortInUse(port)) {
        // A second copy was launched: just bring up the app that is already running.
        console.log(`TabSync is already running at http://localhost:${port}`);
        start(`http://localhost:${port}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
        return;
    }

    // Extract the embedded Python helpers before serving (compiled builds only).
    await getWorkerScriptDir();

    const { main } = await import("./main.ts");
    await main();

    if (Deno.build.standalone && Deno.build.os === "windows") {
        startTrayIcon(`http://localhost:${port}`);
    }
}

if (import.meta.main) {
    try {
        await run();
    } catch (error) {
        console.error(error);
        showFatalError(error);
        Deno.exit(1);
    }
}
