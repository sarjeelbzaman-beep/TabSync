import * as path from "@std/path";
import * as fs from "@std/fs";
import sanitize from "sanitize-filename";
import { addAudio, getTab } from "./tab.ts";
import { getWorkerScriptDir, tabDir } from "./util.ts";
import { resolveFfmpeg, resolvePython, resolveSpotdl, resolveYtDlp, toolEnv } from "./tools.ts";

export interface AudioSearchResult {
    id: string;
    title: string;
    duration: number;
    uploader: string;
    webpageUrl: string;
    album?: string;
}

/** Return a filename that does not clash with existing audio in the tab folder. */
async function uniqueAudioName(tabId: string, base: string): Promise<string> {
    const dir = path.join(tabDir, tabId);
    // Titles can contain characters that are illegal in paths on Windows and
    // macOS (e.g. the quotes in `Song "Title"`). Strip them *before* any fs
    // call, otherwise `fs.exists` fails with `os error 123`.
    const safeBase = sanitize(base).trim() || "audio.mp3";
    const parsed = path.parse(safeBase);
    let name = safeBase;
    let i = 2;
    while (await fs.exists(path.join(dir, name))) {
        name = `${parsed.name} (${i})${parsed.ext}`;
        i++;
    }
    return name;
}

async function runYtDlp(
    args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
    const bin = await resolveYtDlp();
    const ffmpeg = await resolveFfmpeg();

    // Point yt-dlp at a locally-resolved ffmpeg when it isn't on PATH, so
    // audio extraction/conversion still works.
    const prefix: string[] = [];
    if (path.isAbsolute(ffmpeg)) {
        prefix.push("--ffmpeg-location", path.dirname(ffmpeg));
    }

    const command = new Deno.Command(bin, {
        args: [...prefix, ...args],
        env: await toolEnv(),
        stdout: "piped",
        stderr: "piped",
    });
    const { code, stdout, stderr } = await command.output();
    return {
        code,
        stdout: new TextDecoder().decode(stdout),
        stderr: new TextDecoder().decode(stderr),
    };
}

/**
 * Search YouTube for candidate recordings of a song.
 */
export async function searchYoutube(
    query: string,
    limit = 8,
): Promise<AudioSearchResult[]> {
    const { code, stdout, stderr } = await runYtDlp([
        `ytsearch${limit}:${query}`,
        "--dump-json",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--no-progress",
    ]);

    if (code !== 0) {
        throw new Error(`yt-dlp search failed: ${stderr.trim() || "unknown error"}`);
    }

    const results: AudioSearchResult[] = [];
    for (const line of stdout.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        try {
            const j = JSON.parse(trimmed);
            if (j && typeof j.id === "string" && j.webpage_url) {
                results.push({
                    id: j.id,
                    title: j.title || j.id,
                    duration: typeof j.duration === "number" ? j.duration : 0,
                    uploader: j.uploader || j.channel || "",
                    webpageUrl: j.webpage_url,
                });
            }
        } catch {
            // Skip malformed lines
        }
    }

    return results;
}

/**
 * Get the human-readable title of a video/audio URL (for a nice filename).
 */
async function getTitle(url: string): Promise<string> {
    const { code, stdout } = await runYtDlp([
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--print",
        "%(title)s",
        url,
    ]);
    if (code !== 0) {
        return "";
    }
    return stdout.trim();
}

/**
 * Download the audio of a URL, convert to mp3, and attach it to a tab.
 * Returns the stored filename.
 */
export async function downloadAudioToTab(
    tabId: string,
    url: string,
): Promise<{ filename: string }> {
    const tab = await getTab(tabId);

    const tmpDir = await Deno.makeTempDir();
    try {
        const outTemplate = path.join(tmpDir, "%(id)s.%(ext)s");
        const { code, stderr } = await runYtDlp([
            "-x",
            "--audio-format",
            "mp3",
            "-o",
            outTemplate,
            "--no-playlist",
            "--no-warnings",
            "--no-progress",
            url,
        ]);

        if (code !== 0) {
            throw new Error(`yt-dlp download failed: ${stderr.trim() || "unknown error"}`);
        }

        // Find the produced file
        let downloadedPath: string | null = null;
        for await (const entry of Deno.readDir(tmpDir)) {
            if (entry.isFile && entry.name.toLowerCase().endsWith(".mp3")) {
                downloadedPath = path.join(tmpDir, entry.name);
                break;
            }
        }
        if (!downloadedPath) {
            throw new Error("yt-dlp produced no mp3 file");
        }

        const bytes = await Deno.readFile(downloadedPath);
        const title = (await getTitle(url)).trim();
        const base = title ? `${title}.mp3` : `${path.parse(downloadedPath).name}.mp3`;
        const filename = await uniqueAudioName(tabId, base);

        // `addAudio` sanitizes and returns the name actually written to disk;
        // use that so downstream sync steps never touch an illegal path.
        const savedFilename = await addAudio(tab, bytes, filename);

        return { filename: savedFilename };
    } finally {
        await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
    }
}

// --- Spotify (via spotdl) -------------------------------------------------

async function runProcess(
    bin: string,
    args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
    const command = new Deno.Command(bin, {
        args,
        env: await toolEnv(),
        stdout: "piped",
        stderr: "piped",
    });
    const { code, stdout, stderr } = await command.output();
    return {
        code,
        stdout: new TextDecoder().decode(stdout),
        stderr: new TextDecoder().decode(stderr),
    };
}

async function findFileRecursive(
    dir: string,
    ext: string,
): Promise<string | null> {
    for await (const entry of Deno.readDir(dir)) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory) {
            const found = await findFileRecursive(full, ext);
            if (found) {
                return found;
            }
        } else if (entry.isFile && entry.name.toLowerCase().endsWith(ext)) {
            return full;
        }
    }
    return null;
}

/**
 * Search Spotify (via spotdl's metadata API) for candidate tracks.
 */
export async function searchSpotify(
    query: string,
    limit = 8,
): Promise<AudioSearchResult[]> {
    const helper = path.join(await getWorkerScriptDir(), "spotify_search.py");
    const python = await resolvePython();
    const { code, stdout, stderr } = await runProcess(python, [
        helper,
        query,
        String(limit),
    ]);
    if (code !== 0) {
        throw new Error(`Spotify search failed: ${stderr.trim() || "unknown error"}`);
    }

    // The helper prints a single-line JSON array; tolerate stray log lines.
    let parsed: unknown = [];
    for (const line of stdout.trim().split("\n").reverse()) {
        const t = line.trim();
        if (t.startsWith("[")) {
            try {
                parsed = JSON.parse(t);
                break;
            } catch {
                // keep scanning earlier lines
            }
        }
    }

    const items = Array.isArray(parsed) ? parsed as Record<string, unknown>[] : [];
    return items.slice(0, limit).map((s) => ({
        id: String(s.id ?? s.url ?? ""),
        title: String(s.title ?? ""),
        duration: Number(s.duration ?? 0),
        uploader: String(s.artist ?? ""),
        webpageUrl: String(s.url ?? ""),
        album: s.album ? String(s.album) : undefined,
    }));
}

/**
 * Download a Spotify track (audio sourced via spotdl) and attach it to a tab.
 */
export async function downloadSpotifyToTab(
    tabId: string,
    url: string,
): Promise<{ filename: string }> {
    const tab = await getTab(tabId);
    const tmpDir = await Deno.makeTempDir();
    try {
        const outTemplate = path.join(tmpDir, "{title}.{output-ext}");
        const spotdl = await resolveSpotdl();
        const ffmpeg = await resolveFfmpeg();
        const ffmpegArgs = path.isAbsolute(ffmpeg) ? ["--ffmpeg", ffmpeg] : [];
        const { code, stderr } = await runProcess(spotdl, [
            "download",
            url,
            "--output",
            outTemplate,
            "--format",
            "mp3",
            "--bitrate",
            "320k",
            "--headless",
            "--log-level",
            "ERROR",
            ...ffmpegArgs,
        ]);
        if (code !== 0) {
            throw new Error(`spotdl failed: ${stderr.trim() || "unknown error"}`);
        }

        const downloaded = await findFileRecursive(tmpDir, ".mp3");
        if (!downloaded) {
            throw new Error("spotdl produced no mp3 file");
        }

        const bytes = await Deno.readFile(downloaded);
        const base = path.basename(downloaded);
        const filename = await uniqueAudioName(tabId, base);
        const savedFilename = await addAudio(tab, bytes, filename);
        return { filename: savedFilename };
    } finally {
        await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
    }
}
