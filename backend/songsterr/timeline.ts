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

export interface TimelineJSON {
    title: string;
    artist: string;
    bpm: number;
    ticksPerQuarter: number;
    hasRepeats: boolean;
    tracks: TimelineTrack[];
    bars: TimelineBar[];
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
        drumOnsets,
        noteOnsets,
    };
}
