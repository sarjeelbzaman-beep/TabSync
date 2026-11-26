import * as fs from "@std/fs";
import * as path from "@std/path";
import { fileURLToPath } from "node:url";
import childProcess from "node:child_process";
import * as jsonc from "@std/jsonc";
import { FLACDecoder } from "@wasm-audio-decoders/flac";
import { createOggEncoder } from "wasm-media-encoders";
import { supportedAudioFormatList } from "./common.ts";

const denoJSONCPath = path.join(getSourceDir(), "./deno.jsonc");
export const denoJSONC = jsonc.parse(await Deno.readTextFile(denoJSONCPath));
export const isDemoMode = Deno.env.get("MYTABS_DEMO_MODE") === "true";

let version = "unknown";
if (denoJSONC && typeof denoJSONC === "object" && !Array.isArray(denoJSONC) && typeof denoJSONC.version === "string") {
    version = denoJSONC.version;
}

// Parse deno.jsonc
export const appVersion: string = version;

export const host = Deno.env.get("MYTABS_HOST");
export const port = Deno.env.get("MYTABS_PORT") ? parseInt(Deno.env.get("MYTABS_PORT")!) : 47777;

/**
 * Where user data (tabs, audio, config.db, worker scripts) lives.
 *
 * - `DATA_DIR` always wins.
 * - Compiled executables keep data next to the .exe, so the app stays portable
 *   and picks up an existing `data/` folder created by the source version.
 * - Running from source keeps the historical `./data`.
 */
export async function getDataDir() {
    let dataDir = Deno.env.get("DATA_DIR");
    if (!dataDir) {
        dataDir = Deno.build.standalone ? path.join(path.dirname(Deno.execPath()), "data") : "./data";
    }
    await fs.ensureDir(dataDir);
    return dataDir;
}

export const dataDir = await getDataDir();

export async function getTabDir() {
    let dir = path.join(dataDir, "tabs");
    await fs.ensureDir(dir);
    return dir;
}

export const tabDir = await getTabDir();

export function isDev() {
    return process.env.NODE_ENV === "development";
}

export const devOriginList = [
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://127.0.0.1:5175",
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
];

export function getFrontendDir(): string {
    return path.join(getSourceDir(), "./dist");
}

/**
 * After compiled, some files are inside the executable, so the path is different
 */
export function getSourceDir(): string {
    if (Deno.build.standalone) {
        // `..` go up one leve is the root. In case this file moved to another folder in the future, be careful
        return path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    } else {
        return "./";
    }
}

/**
 * For cmd.exe's start command, escape the string
 * @param str
 */
export function escapeString(str: string) {
    return `"${str.replace(/"/g, '""')}"`;
}

export function start(path: string) {
    if (Deno.build.os === "windows") {
        const escapedPath = escapeString(path);
        childProcess.exec(`start "" ${escapedPath}`, { windowsHide: true });
    }
}

/** Python helpers that live in `sync/worker` and are embedded in compiled builds. */
const WORKER_SCRIPT_FILES = [
    "analyze.py",
    "spotify_search.py",
    "validate.py",
    "requirements.txt",
];

let workerScriptDirPromise: Promise<string> | undefined;

/**
 * Directory containing the Python worker scripts.
 *
 * Compiled executables embed these files, but Python (a child process) cannot
 * open files inside the executable's virtual filesystem. So on first use they
 * are extracted to `data/worker/` and executed from there.
 */
export function getWorkerScriptDir(): Promise<string> {
    workerScriptDirPromise ??= resolveWorkerScriptDir();
    return workerScriptDirPromise;
}

async function resolveWorkerScriptDir(): Promise<string> {
    const sourceDir = path.join(getSourceDir(), "sync", "worker");
    if (!Deno.build.standalone) {
        return sourceDir;
    }

    const targetDir = path.join(dataDir, "worker");
    await fs.ensureDir(targetDir);
    for (const name of WORKER_SCRIPT_FILES) {
        let embedded: Uint8Array;
        try {
            embedded = await Deno.readFile(path.join(sourceDir, name));
        } catch {
            continue; // not bundled in this build
        }
        const target = path.join(targetDir, name);
        try {
            const current = await Deno.readFile(target);
            if (current.length === embedded.length && current.every((byte, i) => byte === embedded[i])) {
                continue; // already up to date
            }
        } catch {
            // missing: write it below
        }
        await Deno.writeFile(target, embedded);
    }
    return targetDir;
}

/**
 * Report a fatal startup error. Compiled builds have no console window, so the
 * message is written to a log file and (on Windows) shown in a dialog.
 */
export function showFatalError(error: unknown) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const logPath = path.join(dataDir, "tab-sync-error.log");
    try {
        Deno.writeTextFileSync(logPath, `[${new Date().toISOString()}]\n${message}\n\n`, { append: true });
    } catch { /* best effort */ }

    if (Deno.build.os !== "windows") {
        return;
    }
    try {
        const messagePath = path.join(dataDir, "tab-sync-error.txt");
        Deno.writeTextFileSync(messagePath, `${message}\n\nLog: ${logPath}`);
        const quoted = messagePath.replace(/'/g, "''");
        const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show((Get-Content -Raw -LiteralPath '${quoted}'), 'TabSync failed to start') | Out-Null`;
        childProcess.execFileSync(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
            { windowsHide: true, timeout: 60000 },
        );
    } catch { /* best effort */ }
}

const TRAY_SCRIPT = `param([int]$ParentPid, [string]$Url, [string]$ExePath)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($ExePath)
$notify = New-Object System.Windows.Forms.NotifyIcon
if ($icon) { $notify.Icon = $icon }
$notify.Text = 'TabSync'
$notify.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add('Open TabSync')
$openItem.add_Click({ Start-Process $Url })
$quitItem = $menu.Items.Add('Quit TabSync')
$quitItem.add_Click({
    Stop-Process -Id $ParentPid -Force -ErrorAction SilentlyContinue
    [Environment]::Exit(0)
})
$notify.ContextMenuStrip = $menu
$notify.add_MouseDoubleClick({ Start-Process $Url })
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
    if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
        [Environment]::Exit(0)
    }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
`;

/**
 * Show a system-tray icon for compiled builds, so the windowless server can be
 * reopened or quit. Double-click opens the app; right-click offers Quit.
 */
export function startTrayIcon(url: string) {
    if (Deno.build.os !== "windows" || !Deno.build.standalone) {
        return;
    }
    try {
        const scriptPath = path.join(Deno.env.get("TEMP") ?? dataDir, `tabsync-tray-${Deno.pid}.ps1`);
        Deno.writeTextFileSync(scriptPath, TRAY_SCRIPT);
        const child = childProcess.spawn(
            "powershell.exe",
            [
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                scriptPath,
                "-ParentPid",
                String(Deno.pid),
                "-Url",
                url,
                "-ExePath",
                Deno.execPath(),
            ],
            { detached: true, stdio: "ignore", windowsHide: true },
        );
        child.unref();
    } catch (error) {
        console.error("Failed to start tray icon:", error);
    }
}

export async function flacToOgg(audioFileData: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const decoder = new FLACDecoder();
    try {
        await decoder.ready;

        // Decode the entire FLAC file
        const decoded = await decoder.decodeFile(audioFileData);

        if (!decoded || !decoded.channelData || decoded.channelData.length === 0) {
            throw new Error("Failed to decode FLAC: no audio data");
        }

        const { channelData, sampleRate } = decoded;

        return await encodeOgg(channelData, sampleRate);
    } catch (error) {
        console.error("FLAC to OGG conversion failed:", error);
        throw new Error(`Failed to convert FLAC to OGG: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        // Always free decoder resources
        decoder.free();
    }
}

export async function encodeOgg(channelData: Float32Array[], sampleRate: number): Promise<Uint8Array<ArrayBuffer>> {
    const channels: 1 | 2 = channelData.length === 2 ? 2 : 1;

    // Create OGG encoder (Note: encoder doesn't require explicit cleanup, managed by GC)
    const encoder = await createOggEncoder();
    encoder.configure({
        sampleRate: sampleRate,
        channels: channels,
        // OGG Vorbis quality setting: 8 ≈ 256kbps for stereo
        vbrQuality: 8,
    });

    // Collect all encoded OGG data
    const oggChunks: Uint8Array[] = [];

    // Encode the PCM data
    const encoded = encoder.encode(channelData);
    if (encoded.length > 0) {
        // Copy the data as it's owned by the encoder
        oggChunks.push(new Uint8Array(encoded));
    }

    // Finalize encoding
    const finalChunk = encoder.finalize();
    if (finalChunk.length > 0) {
        oggChunks.push(new Uint8Array(finalChunk));
    }

    // Combine all chunks into single buffer
    const totalLength = oggChunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const oggData = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of oggChunks) {
        oggData.set(chunk, offset);
        offset += chunk.length;
    }

    return oggData;
}

/**
 * Check if filename has supported audio format, throw error if not
 */
export function checkAudioFormat(filename: string): void {
    const ext = path.extname(filename).slice(1).toLowerCase();
    if (!supportedAudioFormatList.includes(ext)) {
        throw new Error("Unsupported audio format");
    }
}

export function checkFilename(filename: string): void {
    // No path traversal
    if (filename.includes("..") || filename.includes("/") || filename.includes("\\") || filename.trim() === "") {
        throw new Error("Invalid filename");
    }
}
