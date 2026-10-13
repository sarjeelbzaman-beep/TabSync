import * as alphaTab from "./songsterr/alphatab.ts";
import * as path from "@std/path";
import { getConfigJSON, getTab, getTabFilePath } from "./tab.ts";
import { tabDir } from "./util.ts";

interface FlatSyncPoint {
    barIndex: number;
    barPosition: number;
    barOccurence: number;
    millisecondOffset: number;
}

/**
 * Parse the its-mytabs "advanced sync" text format
 *   \sync <barIndex> <barOccurence> <millisecondOffset> [barPosition]
 * into alphaTab flat sync points.
 */
export function parseAdvancedSync(text: string): FlatSyncPoint[] {
    const points: FlatSyncPoint[] = [];
    for (const line of text.split("\n")) {
        const m = line.trim().match(/^\\sync\s+(\d+)\s+(\d+)\s+(-?\d+)(?:\s+(\d+))?/);
        if (m) {
            points.push({
                barIndex: parseInt(m[1], 10),
                barOccurence: parseInt(m[2], 10),
                millisecondOffset: parseInt(m[3], 10),
                barPosition: m[4] ? parseInt(m[4], 10) : 0,
            });
        }
    }
    return points;
}

export interface ExportGpResult {
    data: Uint8Array;
    filename: string;
    syncPointCount: number;
}

/**
 * Produce a unified Guitar Pro 7 (.gp) file that embeds the given audio as a
 * backing track and carries the tab's sync points, so Guitar Pro 8 opens it
 * with the audio already locked to the tab.
 */
export async function exportGpWithAudio(
    tabId: string,
    audioFilename: string,
): Promise<ExportGpResult> {
    const tab = await getTab(tabId);
    const tabBytes = await Deno.readFile(getTabFilePath(tab));

    const audioPath = path.join(tabDir, tabId, audioFilename);
    const audioBytes = await Deno.readFile(audioPath);

    const config = await getConfigJSON(tabId);
    const audio = config?.audio.find((a) => a.filename === audioFilename);
    if (!audio) {
        throw new Error("Audio file not found in this tab");
    }

    const settings = new alphaTab.Settings();
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
        tabBytes,
        settings,
    );

    // Embed the audio as a backing track.
    const backingTrack = new alphaTab.model.BackingTrack();
    backingTrack.rawAudioFile = audioBytes;
    score.backingTrack = backingTrack;

    // Attach the sync points.
    const flatPoints = parseAdvancedSync(audio.advancedSync ?? "");
    if (flatPoints.length > 0) {
        score.applyFlatSyncPoints(flatPoints);
    }

    score.finish(settings);
    const data = new alphaTab.exporter.Gp7Exporter().export(score, settings);

    const base = (tab.title || `tab-${tabId}`).replace(/[\\/:*?"<>|]/g, "_");
    return {
        data,
        filename: `${base}.gp`,
        syncPointCount: flatPoints.length,
    };
}
