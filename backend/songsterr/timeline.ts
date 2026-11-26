import * as alphaTab from "./alphatab.ts";

const TICKS_PER_QUARTER = 960;

export interface TimelineTrack {
    index: number;
    name: string;
    isPercussion: boolean;
}

export interface TimelineBar {
    index: number;
    startMs: number;
    endMs: number;
    numerator: number;
    denominator: number;
}

export interface TimelineOnset {
    timeMs: number;
    durationMs: number;
    velocity: number;
    midi: number;
    channel: number;
}

/**
 * A master bar as it is actually *played*, with repeats/jumps unfolded. The
 * same notated bar can appear several times (once per repeat pass); `occurrence`
 * is the 0-based pass index, matching alphaTab's `FlatSyncPoint.barOccurence`.
 */
export interface TimelinePerformedBar {
    barIndex: number;
    occurrence: number;
    startMs: number;
    endMs: number;
}

export interface TimelineJSON {
    title: string;
    artist: string;
    bpm: number;
    ticksPerQuarter: number;
    hasRepeats: boolean;
    tracks: TimelineTrack[];
    bars: TimelineBar[];
    /** Bars in performed (repeat-unfolded) order. */
    performedBars: TimelinePerformedBar[];
    drumOnsets: TimelineOnset[];
    noteOnsets: TimelineOnset[];
}

interface TempoEvent {
    tick: number;
    bpm: number;
}

class CollectHandler implements alphaTab.midi.IMidiFileHandler {
    tempoEvents: TempoEvent[] = [];
    noteEvents: {
        tick: number;
        length: number;
        key: number;
        velocity: number;
        channel: number;
    }[] = [];

    addTimeSignature(_tick: number, _numerator: number, _denominator: number) {}
    addRest(_track: number, _tick: number, _channel: number) {}
    addNote(
        _track: number,
        start: number,
        length: number,
        key: number,
        velocity: number,
        channel: number,
    ) {
        this.noteEvents.push({ tick: start, length, key, velocity, channel });
    }
    addControlChange(
        _track: number,
        _tick: number,
        _channel: number,
        _controller: number,
        _value: number,
    ) {}
    addProgramChange(
        _track: number,
        _tick: number,
        _channel: number,
        _program: number,
    ) {}
    addTempo(tick: number, tempo: number) {
        this.tempoEvents.push({ tick, bpm: tempo });
    }
    addNoteBend(
        _track: number,
        _tick: number,
        _channel: number,
        _key: number,
        _value: number,
    ) {}
    addBend(
        _track: number,
        _tick: number,
        _channel: number,
        _value: number,
    ) {}
    finishTrack(_track: number, _tick: number) {}
    addTickShift(_tickShift: number) {}
}

function msPerTick(bpm: number): number {
    return 60000 / (bpm * TICKS_PER_QUARTER);
}

/**
 * Convert a midi tick position to milliseconds given a list of tempo events.
 */
function buildTickToMs(events: TempoEvent[]): (tick: number) => number {
    const map = [...events].sort((a, b) => a.tick - b.tick);
    if (map.length === 0) {
        map.push({ tick: 0, bpm: 120 });
    }

    return (tick: number): number => {
        let ms = 0;
        let curTick = 0;
        let curBpm = 120;
        for (const ev of map) {
            if (ev.tick <= curTick) {
                curBpm = ev.bpm;
                continue;
            }
            if (tick < ev.tick) {
                break;
            }
            ms += (ev.tick - curTick) * msPerTick(curBpm);
            curTick = ev.tick;
            curBpm = ev.bpm;
        }
        ms += (tick - curTick) * msPerTick(curBpm);
        return ms;
    };
}

/**
 * Load a tab (.gp) and extract its timing timeline: bar boundaries (in ms),
 * tempo, track metadata, and note/drum onsets. This is the "score" side of
 * the audio-to-score alignment.
 */
export function extractTimeline(bytes: Uint8Array): TimelineJSON {
    const settings = new alphaTab.Settings();
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
    score.finish(settings);

    const handler = new CollectHandler();
    const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
    generator.generate();

    const tickToMs = buildTickToMs(handler.tempoEvents);

    const firstTempo = [...handler.tempoEvents].sort((a, b) => a.tick - b.tick)[0];
    const bpm = firstTempo ? firstTempo.bpm : 120;

    const tracks: TimelineTrack[] = score.tracks.map((track, index) => {
        const staff = track.staves[0];
        return {
            index,
            name: track.name || `Track ${index + 1}`,
            isPercussion: !!(staff && staff.isPercussion),
        };
    });

    const bars: TimelineBar[] = score.masterBars.map((mb) => {
        const startMs = tickToMs(mb.start);
        const durationTicks = mb.calculateDuration();
        return {
            index: mb.index,
            startMs,
            endMs: tickToMs(mb.start + durationTicks),
            numerator: mb.timeSignatureNumerator || 4,
            denominator: mb.timeSignatureDenominator || 4,
        };
    });

    // Performed (repeat-unfolded) bar order. `MidiFileGenerator.tickLookup`
    // lists every play-through of every master bar in performance order, which
    // lets us assign the correct `occurrence` to sync points.
    const performedBars: TimelinePerformedBar[] = [];
    const occurrenceCount = new Map<number, number>();
    const tickLookupBars = generator.tickLookup?.masterBars ?? [];
    for (const lookup of tickLookupBars) {
        const barIndex = lookup.masterBar.index;
        const occurrence = occurrenceCount.get(barIndex) ?? 0;
        occurrenceCount.set(barIndex, occurrence + 1);
        performedBars.push({
            barIndex,
            occurrence,
            startMs: tickToMs(lookup.start),
            endMs: tickToMs(lookup.end),
        });
    }
    // Fall back to the notated order if the tick lookup was unavailable.
    if (performedBars.length === 0) {
        for (const bar of bars) {
            performedBars.push({
                barIndex: bar.index,
                occurrence: 0,
                startMs: bar.startMs,
                endMs: bar.endMs,
            });
        }
    }

    const drumOnsets: TimelineOnset[] = [];
    const noteOnsets: TimelineOnset[] = [];
    for (const ev of handler.noteEvents) {
        const onset: TimelineOnset = {
            timeMs: tickToMs(ev.tick),
            durationMs: tickToMs(ev.tick + ev.length) - tickToMs(ev.tick),
            velocity: ev.velocity,
            midi: ev.key,
            channel: ev.channel,
        };
        noteOnsets.push(onset);
        if (ev.channel === 9) {
            drumOnsets.push(onset);
        }
    }

    return {
        title: score.title,
        artist: score.artist,
        bpm,
        ticksPerQuarter: TICKS_PER_QUARTER,
        hasRepeats: score.masterBars.some((mb) =>
            mb.isRepeatStart || (mb.repeatCount ?? 0) > 0 ||
            (mb.alternateEndings ?? 0) > 0
        ),
        tracks,
        bars,
        performedBars,
        drumOnsets,
        noteOnsets,
    };
}

const TUNING_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function tuningNoteName(midi: number): string {
    return TUNING_NOTE_NAMES[((midi % 12) + 12) % 12];
}

/**
 * Turn a set of string tunings (MIDI note numbers, any order) into a friendly
 * name such as "Standard", "Drop C", "Drop C#", "B Standard", "DADGAD".
 *
 * Heuristic: the interval between the two lowest strings is a perfect fifth
 * (7 semitones) for "drop" tunings and a perfect fourth (5) for standard-style
 * tunings. This generalises across string counts and keys.
 */
export function detectTuningName(tunings: number[]): string {
    if (!tunings || tunings.length < 3) {
        return "";
    }

    const asc = [...tunings].sort((a, b) => a - b);
    const gaps = asc.slice(1).map((v, i) => v - asc[i]);
    const pattern = asc.map(tuningNoteName).join(" ");

    const named: Record<string, string> = {
        "D A D G A D": "DADGAD",
        "D A D F# A D": "Open D",
        "E B E G# B E": "Open E",
        "D G D G B D": "Open G",
        "C G C G C E": "Open C",
    };
    if (named[pattern]) {
        return named[pattern];
    }

    const low = tuningNoteName(asc[0]);
    if (gaps[0] === 7) {
        return `Drop ${low}`;
    }
    if (gaps[0] === 5) {
        return low === "E" ? "Standard" : `${low} Standard`;
    }
    return `Custom (${pattern})`;
}

/**
 * Read a tab file and return the likely guitar/bass tuning name (or "" when it
 * cannot be determined). Prefers the first guitar track, then bass, then any
 * other stringed track.
 */
export function extractTuning(bytes: Uint8Array): string {
    try {
        const settings = new alphaTab.Settings();
        const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
        score.finish(settings);

        let guitar: string | null = null;
        let other: string | null = null;

        for (const track of score.tracks) {
            const staff = track.staves?.[0];
            if (!staff) {
                continue;
            }
            // deno-lint-ignore no-explicit-any
            const tunings = ((staff as any).stringTuning?.tunings ?? []) as number[];
            if (tunings.length < 3) {
                continue;
            }
            const name = detectTuningName(tunings);
            if (!name) {
                continue;
            }

            const program = track.playbackInfo?.program ?? 0;
            if (program >= 24 && program <= 31) {
                guitar = guitar ?? name;
            } else {
                other = other ?? name;
            }
        }

        return guitar ?? other ?? "";
    } catch (e) {
        console.warn("extractTuning failed:", e);
        return "";
    }
}
