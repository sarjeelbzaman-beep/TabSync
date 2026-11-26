/**
 * Songsterr reference-timing access.
 *
 * Songsterr publishes, for each song revision, a set of `video-points`: one
 * timestamp (in seconds) per *performed* measure, marking where that measure
 * begins in a specific YouTube video. This is the exact data the Songsterr
 * player itself uses to keep a tab in time with the recording, so aligning to
 * those videos needs no signal processing at all.
 *
 * This module fetches that data and turns it into our sync-point format.
 */

import type { TimelinePerformedBar } from "./timeline.ts";

const SONGSTERR_API_BASE = "https://www.songsterr.com";
const DEFAULT_TIMEOUT_MS = 15000;

const API_HEADERS: Record<string, string> = {
    "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.songsterr.com/a/wsa/recent",
    "Origin": "https://www.songsterr.com",
};

export interface SongsterrMeta {
    songId: number;
    revisionId: number;
    artist: string;
    title: string;
    image?: string;
    tracks: { name?: string; instrument?: string }[];
}

export interface SongsterrVideoPointEntry {
    id?: number;
    revisionId?: number;
    videoId: string;
    feature: string | null;
    status?: string;
    countries?: string[] | null;
    /** Per performed-measure timestamps, in seconds. */
    points: number[];
}

export interface SongsterrAudioSource {
    videoId: string;
    feature: string | null;
    label: string;
    pointCount: number;
    /** True when the point count lines up with this tab's bars. */
    matchesTab: boolean;
    status: string;
}

/**
 * Extract a numeric Songsterr song id from a URL, a `-s123` slug, or a bare id.
 */
export function parseSongsterrSongId(input: string | number | undefined | null): number | null {
    if (typeof input === "number" && Number.isFinite(input)) {
        return input;
    }
    if (typeof input !== "string") {
        return null;
    }
    const trimmed = input.trim();
    const slugMatch = /-s(\d+)(?:[/?#]|$)/.exec(trimmed);
    if (slugMatch) {
        return Number(slugMatch[1]);
    }
    if (/^\d+$/.test(trimmed)) {
        return Number(trimmed);
    }
    return null;
}

/**
 * Best-effort recovery of the source Songsterr song id from an imported tab's
 * `originalFilename`, which the importer builds as `<title>-<songId>.gp`.
 */
export function songIdFromOriginalFilename(originalFilename: string | undefined): number | null {
    if (!originalFilename) {
        return null;
    }
    const m = /-(\d{3,})\.gp$/i.exec(originalFilename);
    return m ? Number(m[1]) : null;
}

async function fetchJson<T>(url: string): Promise<T> {
    const response = await fetch(url, {
        headers: API_HEADERS,
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`Songsterr API ${response.status} for ${url}`);
    }
    return await response.json() as T;
}

export async function fetchSongsterrMeta(songId: number): Promise<SongsterrMeta> {
    const meta = await fetchJson<{
        songId: number;
        revisionId: number;
        artist?: string;
        title?: string;
        image?: string;
        tracks?: { name?: string; instrument?: string }[];
    }>(`${SONGSTERR_API_BASE}/api/meta/${songId}`);

    return {
        songId: meta.songId ?? songId,
        revisionId: meta.revisionId,
        artist: meta.artist ?? "",
        title: meta.title ?? "",
        image: meta.image,
        tracks: Array.isArray(meta.tracks) ? meta.tracks : [],
    };
}

export async function fetchSongsterrVideoPoints(
    songId: number,
    revisionId: number,
): Promise<SongsterrVideoPointEntry[]> {
    const entries = await fetchJson<SongsterrVideoPointEntry[]>(
        `${SONGSTERR_API_BASE}/api/video-points/${songId}/${revisionId}/list`,
    );
    if (!Array.isArray(entries)) {
        return [];
    }
    return entries.filter((e) => typeof e?.videoId === "string" && Array.isArray(e?.points));
}

function featureLabel(feature: string | null): string {
    switch ((feature ?? "").toLowerCase()) {
        case "":
            return "Full mix (Songsterr default)";
        case "backing":
            return "Backing track";
        case "solo":
            return "Solo";
        case "playthrough":
            return "Playthrough";
        case "alternative":
            return "Alternative";
        default:
            return feature!;
    }
}

/**
 * List the audio sources Songsterr has timing for, best matches first.
 *
 * @param expectedBars Number of performed bars in the local tab (used to flag
 *   sources whose point count lines up with the tab).
 */
export async function listSongsterrSources(
    songId: number,
    revisionId: number,
    expectedBars: number,
): Promise<SongsterrAudioSource[]> {
    const entries = await fetchSongsterrVideoPoints(songId, revisionId);

    const seen = new Set<string>();
    const sources: SongsterrAudioSource[] = [];
    for (const entry of entries) {
        const key = `${entry.videoId}:${entry.points.length}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        sources.push({
            videoId: entry.videoId,
            feature: entry.feature ?? null,
            label: featureLabel(entry.feature ?? null),
            pointCount: entry.points.length,
            matchesTab: expectedBars > 0 && Math.abs(entry.points.length - expectedBars) <= 1,
            status: entry.status ?? "unknown",
        });
    }

    sources.sort((a, b) => {
        if (a.matchesTab !== b.matchesTab) {
            return a.matchesTab ? -1 : 1;
        }
        const aDefault = a.feature === null ? 0 : 1;
        const bDefault = b.feature === null ? 0 : 1;
        if (aDefault !== bDefault) {
            return aDefault - bDefault;
        }
        return a.pointCount - b.pointCount;
    });

    return sources;
}

export interface ExactSyncResult {
    syncMethod: "advanced";
    simpleSync: number;
    advancedSync: string;
    /** Number of points mapped. */
    mappedPoints: number;
    /** How the points were mapped onto the tab. */
    mapping: "performed" | "notated";
    firstPointMs: number;
    lastPointMs: number;
}

/**
 * Turn Songsterr `points` (seconds, one per performed measure) into our sync
 * directives (`\sync <bar> <occurrence> <ms>`), anchoring each point to the tab
 * bar that is played at that position.
 *
 * Returns null when the point count does not line up with the tab, so the
 * caller can fall back to the DSP engine instead of emitting a wrong sync.
 */
export function buildExactSync(
    points: number[],
    performedBars: TimelinePerformedBar[],
    notatedBarCount: number,
): ExactSyncResult | null {
    if (!points.length) {
        return null;
    }

    const targets: { barIndex: number; occurrence: number }[] = [];
    let mapping: "performed" | "notated";

    if (performedBars.length > 0 && Math.abs(points.length - performedBars.length) <= 1) {
        mapping = "performed";
        for (let i = 0; i < points.length; i++) {
            const bar = performedBars[Math.min(i, performedBars.length - 1)];
            targets.push({ barIndex: bar.barIndex, occurrence: bar.occurrence });
        }
    } else if (notatedBarCount > 0 && Math.abs(points.length - notatedBarCount) <= 1) {
        mapping = "notated";
        for (let i = 0; i < points.length; i++) {
            targets.push({ barIndex: Math.min(i, notatedBarCount - 1), occurrence: 0 });
        }
    } else {
        return null;
    }

    const lines: string[] = [];
    let lastBar = -1;
    let lastOccurrence = -1;
    for (let i = 0; i < points.length; i++) {
        const target = targets[i];
        const ms = Math.max(0, Math.round(points[i] * 1000));
        // Skip a duplicate mapping (e.g. a trailing entry for the same bar).
        if (target.barIndex === lastBar && target.occurrence === lastOccurrence) {
            continue;
        }
        lastBar = target.barIndex;
        lastOccurrence = target.occurrence;
        lines.push(`\\sync ${target.barIndex} ${target.occurrence} ${ms}`);
    }

    if (!lines.length) {
        return null;
    }

    return {
        syncMethod: "advanced",
        simpleSync: Math.max(0, Math.round(points[0] * 1000)),
        advancedSync: lines.join("\n"),
        mappedPoints: lines.length,
        mapping,
        firstPointMs: Math.max(0, Math.round(points[0] * 1000)),
        lastPointMs: Math.max(0, Math.round(points[points.length - 1] * 1000)),
    };
}

/**
 * Fetch the points for one specific video and build an exact sync for the tab.
 */
export async function exactSyncForVideo(
    songId: number,
    revisionId: number,
    videoId: string,
    performedBars: TimelinePerformedBar[],
    notatedBarCount: number,
): Promise<ExactSyncResult | null> {
    const entries = await fetchSongsterrVideoPoints(songId, revisionId);
    const candidates = entries.filter((e) => e.videoId === videoId);
    if (!candidates.length) {
        return null;
    }

    // The same video can have several point-sets (one per synced revision);
    // prefer the one whose point count lines up with this tab.
    candidates.sort((a, b) => {
        const da = Math.abs(a.points.length - performedBars.length);
        const db = Math.abs(b.points.length - performedBars.length);
        return da - db;
    });

    for (const entry of candidates) {
        const result = buildExactSync(entry.points, performedBars, notatedBarCount);
        if (result) {
            return result;
        }
    }
    return null;
}
