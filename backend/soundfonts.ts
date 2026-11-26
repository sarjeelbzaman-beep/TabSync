import * as path from "@std/path";
import * as fs from "@std/fs";
import { dataDir } from "./util.ts";

/**
 * User-supplied SoundFonts for playback.
 *
 * Drop `.sf2` / `.sf3` files into `data/soundfonts/` (git-ignored) and they
 * become selectable in Settings as an extra guitar tone. They are loaded
 * *appended* to the built-in SoundFont, and alphaTab resolves the most recently
 * loaded preset first, so a guitar preset in these files overrides the built-in
 * one for the same bank/program.
 */

export const soundFontDir = path.join(dataDir, "soundfonts");

export interface SoundFontFile {
    name: string;
    size: number;
}

export async function ensureSoundFontDir(): Promise<string> {
    await fs.ensureDir(soundFontDir);
    return soundFontDir;
}

/** List the available `.sf2` / `.sf3` files, sorted by name. */
export async function listSoundFonts(): Promise<SoundFontFile[]> {
    const dir = await ensureSoundFontDir();
    const files: SoundFontFile[] = [];
    for await (const entry of Deno.readDir(dir)) {
        if (!entry.isFile) {
            continue;
        }
        const lower = entry.name.toLowerCase();
        if (!lower.endsWith(".sf2") && !lower.endsWith(".sf3")) {
            continue;
        }
        const stat = await Deno.stat(path.join(dir, entry.name));
        files.push({ name: entry.name, size: stat.size });
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return files;
}

/**
 * Resolve a SoundFont filename to an absolute path inside `data/soundfonts/`.
 * Returns null if the name is invalid or the file does not exist.
 */
export async function getSoundFontPath(name: string): Promise<string | null> {
    if (
        name.trim() === "" ||
        name.includes("..") ||
        name.includes("/") ||
        name.includes("\\")
    ) {
        return null;
    }
    const full = path.join(soundFontDir, name);
    try {
        const stat = await Deno.stat(full);
        return stat.isFile ? full : null;
    } catch {
        return null;
    }
}
