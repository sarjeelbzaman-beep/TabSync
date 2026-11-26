import * as cheerio from "cheerio";
import type {
    ConversionWarning,
    SongsterrRevisionTrackInput,
    SongsterrRevisionTrackPayload,
    SongsterrStateMetaCurrent,
    SongsterrStateMetaCurrentTrack,
} from "./types.ts";
import { SongsterrToAlphaTabConverter } from "./converter.ts";

const SONGSTERR_URL_REGEX = /^https:\/\/www\.songsterr\.com\/a\/wsa\/.*/;

const CDN_BASE_URL = "https://dqsljvtekg760.cloudfront.net";
const CDN_BASE_URL_2 = "https://d3d3l6a6rcgkaf.cloudfront.net";

const DEFAULT_TIMEOUT_MS = 8000;

const BROWSER_DOCUMENT_HEADERS: Record<string, string> = {
    "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    "Accept":
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "sec-ch-ua":
        '"Google Chrome";v="121", "Not-A.Brand";v="8", "Chromium";v="121"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "sec-fetch-user": "?1",
    "Upgrade-Insecure-Requests": "1",
    "Connection": "keep-alive",
};

const BROWSER_LIKE_HEADERS: Record<string, string> = {
    "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "sec-ch-ua":
        '"Google Chrome";v="121", "Not-A.Brand";v="8", "Chromium";v="121"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    "Referer": "https://www.songsterr.com/a/wsa/recent",
    "Origin": "https://www.songsterr.com",
    "Connection": "keep-alive",
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
};

export interface ImportTabResult {
    data: Uint8Array;
    title: string;
    artist: string;
    filename: string;
    warnings: ConversionWarning[];
    songsterr: { songId: number; revisionId: number; url: string };
}

export function isSongsterrUrl(url: unknown): url is string {
    return typeof url === "string" && SONGSTERR_URL_REGEX.test(url);
}

async function fetchWithTimeout(
    url: string,
    headers: Record<string, string>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
    return await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
    });
}

/**
 * Extract the embedded Songsterr state payload from the tab page HTML.
 * Songsterr renders a `<script id="state" type="application/json">` with the
 * current song metadata; the raw text node is the JSON. A regex on the raw
 * HTML is the most faithful match to the original `.nodeValue` extraction and
 * avoids HTML-entity quirks in DOM parsers; cheerio is the fallback.
 */
function extractStateScript(html: string): string {
    const scriptMatch = /<script[^>]*\bid=["']state["'][^>]*>([\s\S]*?)<\/script>/i
        .exec(html);
    if (scriptMatch) {
        return scriptMatch[1];
    }

    const $ = cheerio.load(html);
    return $("#state").text() || $("#state").html() || "";
}

function parseStateMeta(html: string): SongsterrStateMetaCurrent {
    const stateText = extractStateScript(html);
    if (!stateText || !stateText.trim()) {
        throw new Error("Unable to find Songsterr state payload in page HTML");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(stateText);
    } catch (e) {
        throw new Error(
            `Unable to parse Songsterr state payload: ${(e as Error).message}`,
        );
    }

    const current = (parsed as { meta?: { current?: unknown } })?.meta?.current;
    const c = current as {
        songId?: number;
        revisionId?: number;
        image?: string;
        title?: string;
        artist?: string;
        tracks?: SongsterrStateMetaCurrentTrack[];
    };

    if (!c?.songId || !c?.revisionId || !c?.image) {
        throw new Error("Songsterr state payload missing required revision fields");
    }

    return {
        songId: c.songId,
        revisionId: c.revisionId,
        image: c.image,
        title: c.title || "Song",
        artist: c.artist || "Unknown Artist",
        tracks: Array.isArray(c.tracks) ? c.tracks : [],
    };
}

async function fetchStateMeta(url: string): Promise<SongsterrStateMetaCurrent> {
    const response = await fetchWithTimeout(url, BROWSER_DOCUMENT_HEADERS);
    if (!response.ok) {
        throw new Error(`Failed to fetch Songsterr page (${response.status})`);
    }
    const html = await response.text();
    return parseStateMeta(html);
}

function buildRevisionUrl(
    songId: number,
    revisionId: number,
    image: string,
    partId: number,
    cdnBaseUrl: string,
): string {
    return `${cdnBaseUrl}/${songId}/${revisionId}/${image}/${partId}.json`;
}

async function fetchAllPartRevisions(
    stateMeta: SongsterrStateMetaCurrent,
    cdnBaseUrl: string,
): Promise<SongsterrRevisionTrackInput[]> {
    const tracks = stateMeta.tracks
        .filter((track) => typeof track.partId === "number")
        .sort((left, right) => left.partId - right.partId);

    const results = await Promise.all(
        tracks.map(async (track) => {
            const revisionUrl = buildRevisionUrl(
                stateMeta.songId,
                stateMeta.revisionId,
                stateMeta.image,
                track.partId,
                cdnBaseUrl,
            );

            const response = await fetchWithTimeout(
                revisionUrl,
                BROWSER_LIKE_HEADERS,
            );

            if (!response.ok) {
                console.warn(
                    `Failed to fetch part ${track.partId} (${response.status})`,
                );
                return null;
            }

            const revision = await response.json() as SongsterrRevisionTrackPayload;
            return { trackMeta: track, revision };
        }),
    );

    const revisions = results.filter(Boolean) as SongsterrRevisionTrackInput[];
    return revisions;
}

async function fetchAllPartRevisionsWithFallback(
    stateMeta: SongsterrStateMetaCurrent,
): Promise<SongsterrRevisionTrackInput[]> {
    const primary = await fetchAllPartRevisions(stateMeta, CDN_BASE_URL);
    if (primary.length > 0) {
        return primary;
    }
    console.warn("Primary CDN returned no revisions, retrying with alternate CDN");
    return await fetchAllPartRevisions(stateMeta, CDN_BASE_URL_2);
}

function buildFileName(title: string, songId: number): string {
    let normalized = title;
    if (!/[^a-zA-Z0-9\s]/.test(title)) {
        normalized = title
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .replace(/\s+/g, "-");
    }
    return `${normalized}-${songId}.gp`;
}

/**
 * Full import: Songsterr tab URL → Guitar Pro 7 (.gp) bytes.
 */
export async function importTabFromUrl(url: string): Promise<ImportTabResult> {
    if (!isSongsterrUrl(url)) {
        throw new Error("A valid Songsterr tab URL is required");
    }

    const stateMeta = await fetchStateMeta(url);
    const revisions = await fetchAllPartRevisionsWithFallback(stateMeta);

    if (revisions.length === 0) {
        throw new Error(
            `Unable to fetch any revision payloads for songId ${stateMeta.songId}`,
        );
    }

    const converter = new SongsterrToAlphaTabConverter();
    const { data, warnings } = converter.toGp7({
        meta: stateMeta,
        revisions,
    });

    const filename = buildFileName(stateMeta.title, stateMeta.songId);

    return {
        data,
        title: stateMeta.title,
        artist: stateMeta.artist,
        filename,
        warnings,
        songsterr: {
            songId: stateMeta.songId,
            revisionId: stateMeta.revisionId,
            url,
        },
    };
}
