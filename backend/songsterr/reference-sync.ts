/**
 * "Songsterr reference sync": one-click, exact alignment.
 *
 * When a tab came from Songsterr we know its source song/revision, and that
 * lets us read Songsterr's own per-measure timestamps for a chosen YouTube
 * video. Applying those needs no DSP at all — it is the same timing data the
 * Songsterr player uses — so a freshly imported tab locks perfectly in time.
 */

import * as path from "@std/path";
import * as fs from "@std/fs";
import { getTab, getTabFilePath, updateAudio, updateConfigJSON, writeTabInfo } from "../tab.ts";
import { downloadAudioToTab } from "../audio-import.ts";
import type { SongsterrRef, TabInfo } from "../zod.ts";
import { extractTimeline } from "./timeline.ts";
import { tabDir } from "../util.ts";
import { supportedAudioFormatList } from "../common.ts";
import { exactSyncForVideo, fetchSongsterrMeta, listSongsterrSources, type SongsterrAudioSource } from "./video-points.ts";
import { songIdFromOriginalFilename } from "./video-points.ts";

/**
 * Determine a tab's Songsterr source. Uses the stored reference when present,
 * otherwise recovers the song id from the imported filename and backfills it.
 */
export async function resolveSongsterrRef(tab: TabInfo): Promise<SongsterrRef | null> {
    if (tab.songsterr) {
        return tab.songsterr;
    }

    const songId = songIdFromOriginalFilename(tab.originalFilename);
    if (!songId) {
        return null;
    }

    try {
        const meta = await fetchSongsterrMeta(songId);
        const ref: SongsterrRef = { songId, revisionId: meta.revisionId };
        await writeTabInfo({ ...tab, songsterr: ref });
        return ref;
    } catch {
        return null;
    }
}

export interface SongsterrSourcesForTab {
    available: boolean;
    songId?: number;
    revisionId?: number;
    artist?: string;
    title?: string;
    notatedBars?: number;
    performedBars?: number;
    hasRepeats?: boolean;
    sources?: SongsterrAudioSource[];
    error?: string;
}

export async function listSourcesForTab(tabId: string): Promise<SongsterrSourcesForTab> {
    const tab = await getTab(tabId);
    const ref = await resolveSongsterrRef(tab);
    if (!ref) {
        return { available: false };
    }

    try {
        const bytes = await Deno.readFile(getTabFilePath(tab));
        const timeline = extractTimeline(bytes);
        const [meta, sources] = await Promise.all([
            fetchSongsterrMeta(ref.songId).catch(() => null),
            listSongsterrSources(ref.songId, ref.revisionId, timeline.performedBars.length),
        ]);

        return {
            available: true,
            songId: ref.songId,
            revisionId: ref.revisionId,
            artist: meta?.artist ?? tab.artist,
            title: meta?.title ?? tab.title,
            notatedBars: timeline.bars.length,
            performedBars: timeline.performedBars.length,
            hasRepeats: timeline.hasRepeats,
            sources,
        };
    } catch (e) {
        return { available: true, songId: ref.songId, revisionId: ref.revisionId, error: (e as Error).message };
    }
}

export interface ExactSyncApplyResult {
    filename: string;
    syncMethod: "advanced";
    simpleSync: number;
    advancedSync: string;
    mappedPoints: number;
    mapping: string;
    firstPointMs: number;
    lastPointMs: number;
}

/**
 * Make `keepFilename` the tab's only audio file.
 *
 * Applying an exact sync downloads a fresh recording, so anything already in
 * the tab folder (older downloads, separated stems, muted mixes) is stale and
 * only wastes disk space. Returns the filename to use — the "clean" name once
 * a leftover `(2)` duplicate suffix is no longer needed.
 */
async function replaceTabAudio(tab: TabInfo, keepFilename: string): Promise<string> {
    const folder = path.join(tabDir, tab.id.toString());

    for await (const entry of Deno.readDir(folder)) {
        if (!entry.isFile || entry.name === keepFilename) {
            continue;
        }
        const ext = path.extname(entry.name).slice(1).toLowerCase();
        if (!supportedAudioFormatList.includes(ext)) {
            continue;
        }
        await Deno.remove(path.join(folder, entry.name)).catch(() => {});
    }

    // `uniqueAudioName` appends " (2)" when a file with that title already
    // exists. Now that the old files are gone, restore the plain title.
    let finalFilename = keepFilename;
    const parsed = path.parse(keepFilename);
    const cleanName = `${parsed.name.replace(/ \(\d+\)$/, "")}${parsed.ext}`;
    if (cleanName !== keepFilename && !await fs.exists(path.join(folder, cleanName))) {
        await Deno.rename(path.join(folder, keepFilename), path.join(folder, cleanName));
        finalFilename = cleanName;
    }

    // Drop config entries for the files that no longer exist.
    await updateConfigJSON(tab.id, async (config) => {
        config.audio = config.audio.filter((audio) => audio.filename === finalFilename);
    });

    return finalFilename;
}

/**
 * Download a Songsterr-referenced video's audio and lock the tab to it using
 * Songsterr's own timestamps.
 */
export async function applyExactSync(
    tabId: string,
    videoId: string,
): Promise<ExactSyncApplyResult> {
    const tab = await getTab(tabId);
    const ref = await resolveSongsterrRef(tab);
    if (!ref) {
        throw new Error("This tab was not imported from Songsterr, so exact sync is unavailable.");
    }

    const bytes = await Deno.readFile(getTabFilePath(tab));
    const timeline = extractTimeline(bytes);

    const sync = await exactSyncForVideo(
        ref.songId,
        ref.revisionId,
        videoId,
        timeline.performedBars,
        timeline.bars.length,
    );

    if (!sync) {
        throw new Error(
            "Songsterr's timing for this video does not match this tab's bars " +
                "(the tab or video was revised). Try another source, or use Auto-sync.",
        );
    }

    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const { filename: downloaded } = await downloadAudioToTab(tabId, url);

    // Exact sync replaces the tab's audio: remove older downloads and any
    // derived stems/mixes so repeated applies don't pile up duplicates.
    const filename = await replaceTabAudio(tab, downloaded);

    await updateAudio(tab, filename, {
        syncMethod: "advanced",
        simpleSync: sync.simpleSync,
        advancedSync: sync.advancedSync,
    });

    return {
        filename,
        syncMethod: sync.syncMethod,
        simpleSync: sync.simpleSync,
        advancedSync: sync.advancedSync,
        mappedPoints: sync.mappedPoints,
        mapping: sync.mapping,
        firstPointMs: sync.firstPointMs,
        lastPointMs: sync.lastPointMs,
    };
}

/**
 * Import-time convenience: fetch the best matching Songsterr source and lock
 * the tab to it with no user interaction. Bails out quietly (returns null) when
 * the tab has no Songsterr origin or no source whose timing matches its bars.
 *
 * Toggles `songsterrSyncPending` on the tab so the UI can show progress.
 */
export async function autoApplyBestSource(
    tabId: string,
): Promise<ExactSyncApplyResult | null> {
    const setPending = async (pending: boolean) => {
        try {
            const current = await getTab(tabId);
            if (!!current.songsterrSyncPending === pending) {
                return;
            }
            await writeTabInfo({ ...current, songsterrSyncPending: pending });
        } catch {
            // Non-fatal: the flag is only a UI hint.
        }
    };

    await setPending(true);
    try {
        const info = await listSourcesForTab(tabId);
        if (!info.available) {
            return null;
        }
        const matching = (info.sources ?? []).filter((s) => s.matchesTab);
        if (!matching.length) {
            return null;
        }
        // Prefer Songsterr's own default recording, else the first exact match.
        const best = matching.find((s) => s.feature === null) ?? matching[0];
        return await applyExactSync(tabId, best.videoId);
    } finally {
        await setPending(false);
    }
}
