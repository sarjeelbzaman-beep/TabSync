import * as path from "@std/path";

/**
 * Locate external command-line tools (yt-dlp, ffmpeg, python, spotdl) that the
 * audio search / download / sync features depend on.
 *
 * These tools are frequently installed somewhere that is *not* on the system
 * PATH (for example the per-user Python `Scripts` folder, winget links, scoop
 * shims, or a bundled ffmpeg). Resolving them explicitly here means the app
 * works without the user having to edit their PATH.
 *
 * Every resolver checks an environment-variable override first, then a list of
 * well-known install locations, and finally falls back to the bare command
 * name so a normal PATH lookup still works.
 */

const IS_WINDOWS = Deno.build.os === "windows";
const EXE = IS_WINDOWS ? ".exe" : "";

function homeDir(): string | undefined {
    return Deno.env.get("USERPROFILE") || Deno.env.get("HOME");
}

function localAppData(): string | undefined {
    return Deno.env.get("LOCALAPPDATA");
}

function programData(): string | undefined {
    return Deno.env.get("ProgramData");
}

async function isFile(p: string): Promise<boolean> {
    try {
        return (await Deno.stat(p)).isFile;
    } catch {
        return false;
    }
}

async function firstExisting(candidates: string[]): Promise<string | null> {
    for (const p of candidates) {
        if (await isFile(p)) {
            return p;
        }
    }
    return null;
}

/**
 * All per-user Python installs, newest first. Each entry is the `python.exe`
 * path; the matching `Scripts` directory is derived from it.
 */
async function pythonInstallDirs(): Promise<string[]> {
    const home = homeDir();
    if (!home) {
        return [];
    }
    const roots = [
        path.join(home, "AppData", "Local", "Programs", "Python"),
        path.join(home, "AppData", "Local", "Microsoft", "WindowsApps"),
        path.join(home, "scoop", "apps", "python", "current"),
    ];

    const dirs: string[] = [];
    for (const root of roots) {
        try {
            for await (const entry of Deno.readDir(root)) {
                if (entry.isDirectory && /^Python\d+/i.test(entry.name)) {
                    dirs.push(path.join(root, entry.name));
                }
            }
        } catch {
            // Directory doesn't exist - skip.
        }
    }
    // Newest (highest version number) first.
    return dirs.sort().reverse();
}

/** Candidate `Scripts` directories that usually hold console scripts. */
async function scriptsDirs(): Promise<string[]> {
    const home = homeDir();
    const local = localAppData();
    const dirs: string[] = [];

    for (const pythonDir of await pythonInstallDirs()) {
        dirs.push(path.join(pythonDir, "Scripts"));
    }

    if (home) {
        dirs.push(path.join(home, ".local", "bin"));
        dirs.push(path.join(home, "scoop", "shims"));
    }
    if (local) {
        dirs.push(path.join(local, "Microsoft", "WinGet", "Links"));
        dirs.push(path.join(local, "Programs", "Python", "Scripts"));
    }
    const pd = programData();
    if (pd) {
        dirs.push(path.join(pd, "chocolatey", "bin"));
    }
    if (IS_WINDOWS) {
        dirs.push("C:\\ffmpeg\\bin");
        dirs.push("C:\\Program Files\\ffmpeg\\bin");
    }
    return dirs;
}

/**
 * Find a console script (yt-dlp, spotdl) by name. Uses the env override when
 * present, otherwise searches the known scripts directories.
 */
async function resolveScript(envVar: string, names: string[]): Promise<string | null> {
    const override = Deno.env.get(envVar);
    if (override && override.trim()) {
        return override.trim();
    }
    for (const dir of await scriptsDirs()) {
        for (const name of names) {
            const p = path.join(dir, name + EXE);
            if (await isFile(p)) {
                return p;
            }
        }
    }
    return null;
}

/** Resolve the `python` interpreter to run the helper scripts. */
export async function resolvePython(): Promise<string> {
    const override = Deno.env.get("PYTHON_PATH");
    if (override && override.trim()) {
        return override.trim();
    }

    // Prefer a real interpreter over the Windows Store "app execution alias"
    // stub (which lives in WindowsApps and merely opens the Store).
    const home = homeDir();
    const candidates: string[] = [];
    for (const pythonDir of await pythonInstallDirs()) {
        candidates.push(path.join(pythonDir, "python" + EXE));
    }
    if (home) {
        candidates.push(path.join(home, "scoop", "shims", "python" + EXE));
        candidates.push(path.join(home, ".local", "bin", "python" + EXE));
    }
    const local = localAppData();
    if (local) {
        candidates.push(path.join(local, "Microsoft", "WinGet", "Links", "python" + EXE));
    }

    const found = await firstExisting(candidates);
    return found ?? (IS_WINDOWS ? "python" : "python3");
}

/** Resolve the `yt-dlp` executable. */
export async function resolveYtDlp(): Promise<string> {
    const found = await resolveScript("YTDLP_PATH", ["yt-dlp"]);
    return found ?? "yt-dlp";
}

/** Resolve the `spotdl` executable. */
export async function resolveSpotdl(): Promise<string> {
    const found = await resolveScript("SPOTDL_PATH", ["spotdl"]);
    return found ?? "spotdl";
}

/** Resolve the `ffmpeg` executable (used to extract/convert audio). */
export async function resolveFfmpeg(): Promise<string> {
    const override = Deno.env.get("FFMPEG_PATH");
    if (override && override.trim()) {
        return override.trim();
    }

    const candidates: string[] = [];
    const local = localAppData();
    // ffmpeg is often bundled inside another app; these are common spots.
    if (local) {
        candidates.push(path.join(local, "Programs", "LNV", "Stremio-4", "ffmpeg" + EXE));
        candidates.push(path.join(local, "Microsoft", "WinGet", "Links", "ffmpeg" + EXE));
    }
    for (const dir of await scriptsDirs()) {
        candidates.push(path.join(dir, "ffmpeg" + EXE));
    }

    const found = await firstExisting(candidates);
    return found ?? "ffmpeg";
}

/**
 * Environment for spawned child processes: prepend the directories of the
 * resolved tools to PATH so that tools which shell out to each other (yt-dlp
 * calling ffmpeg, spotdl calling ffmpeg) can find what they need.
 */
export async function toolEnv(): Promise<Record<string, string>> {
    const dirs: string[] = [];
    const collect = (p: string) => {
        if (path.isAbsolute(p)) {
            const dir = path.dirname(p);
            if (!dirs.includes(dir)) {
                dirs.push(dir);
            }
        }
    };

    for (const p of [await resolveFfmpeg(), await resolveYtDlp(), await resolveSpotdl(), await resolvePython()]) {
        collect(p);
    }

    const sep = IS_WINDOWS ? ";" : ":";
    const current = Deno.env.get("PATH") ?? "";
    const merged = [...dirs, current].filter((s) => s !== "").join(sep);
    return { PATH: merged };
}
