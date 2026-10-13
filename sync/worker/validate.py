"""
TabSync validation harness.

Produces a visual overlay and a per-bar residual report showing how well a
tab's bar grid locks onto the real recording. Residuals are measured against
*beats* and (independently detected) *downbeats*.

Usage:
    python validate.py <timeline.json> <audio> <syncpoints.json> <outdir> [drums]
        syncpoints.json = [{"bar": 0, "ms": 1234}, ...]  (or "-" for identity)
        drums           = optional path to an isolated drums stem

Writes <outdir>/overlay.png and <outdir>/report.csv; prints a summary JSON.
"""

import json
import sys

import numpy as np
import librosa
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HOP = 512


def load_json(path):
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def map_bar_ms(sync_points, bars):
    """Return audio-ms for every bar, interpolating between sync points."""
    if not sync_points:
        return [b["startMs"] for b in bars]
    pts = sorted(sync_points, key=lambda p: p["bar"])
    bar_ms = []
    for b in bars:
        idx = b["index"]
        ms = None
        for i, p in enumerate(pts):
            if p["bar"] == idx:
                ms = p["ms"]
                break
            if p["bar"] > idx:
                if i == 0:
                    ms = p["ms"]
                else:
                    p0, p1 = pts[i - 1], p
                    frac = (idx - p0["bar"]) / (p1["bar"] - p0["bar"])
                    ms = p0["ms"] + frac * (p1["ms"] - p0["ms"])
                break
        if ms is None:
            ms = pts[-1]["ms"]
        bar_ms.append(ms)
    return bar_ms


def detect_beats_and_downbeats(onset_env, sr, numerator):
    """Beat times plus an independently-phased downbeat grid.

    The downbeat phase is chosen as the one whose beats carry the most onset
    energy (downbeats are the strongest accents), constrained by the tab's
    time-signature numerator. This is independent of the tab's sync offset.
    """
    tempo, beats = librosa.beat.beat_track(
        onset_envelope=onset_env, sr=sr, hop_length=HOP
    )
    if beats.size == 0:
        return float(np.atleast_1d(tempo)[0]), np.array([]), np.array([]), 0

    n = max(1, int(numerator))
    best_phase, best_energy = 0, -1.0
    for phase in range(n):
        db = beats[phase::n]
        if db.size == 0:
            continue
        e = float(onset_env[db].sum())
        if e > best_energy:
            best_energy, best_phase = e, phase

    downbeats = beats[best_phase::n]
    beat_times = librosa.frames_to_time(beats, sr=sr, hop_length=HOP)
    db_times = librosa.frames_to_time(downbeats, sr=sr, hop_length=HOP)
    return float(np.atleast_1d(tempo)[0]), beat_times, db_times, best_phase


def nearest_residual(query_ms, grid_times_s):
    """Signed residual of each query (ms) to the nearest grid time (s)."""
    if grid_times_s.size == 0:
        return np.full(len(query_ms), np.nan)
    grid_ms = grid_times_s * 1000.0
    out = []
    for ms in query_ms:
        i = int(np.argmin(np.abs(grid_ms - ms)))
        out.append(ms - float(grid_ms[i]))
    return np.array(out)


def main(timeline_path, audio_path, sync_path, outdir, drums_path=None):
    timeline = load_json(timeline_path)
    sync_points = load_json(sync_path) if sync_path != "-" else []
    bars = timeline["bars"]
    numerator = bars[0]["numerator"] if bars else 4

    analysis_audio = drums_path if drums_path else audio_path
    y, sr = librosa.load(analysis_audio, sr=22050, mono=True)
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    env_times = librosa.frames_to_time(np.arange(len(onset_env)), sr=sr, hop_length=HOP)

    tempo, beat_times, db_times, phase = detect_beats_and_downbeats(onset_env, sr, numerator)

    bar_ms = map_bar_ms(sync_points, bars)
    beat_resid = nearest_residual(bar_ms, beat_times)
    db_resid = nearest_residual(bar_ms, db_times)

    # Drop the tail where the beat tracker stopped finding beats (no drums).
    last_beat_ms = beat_times[-1] * 1000.0 if beat_times.size else 0.0
    in_range = np.array([ms <= last_beat_ms + 1000 for ms in bar_ms])

    def summarize(resid):
        r = resid[in_range]
        r = r[~np.isnan(r)]
        if r.size == 0:
            return {k: None for k in ("mean", "median", "max")}
        return {
            "mean": round(float(r.mean()), 1),
            "median": round(float(np.median(r)), 1),
            "max": round(float(np.abs(r).max()), 1),
        }

    # --- overlay ---
    fig, ax = plt.subplots(figsize=(20, 4))
    ax.plot(env_times, onset_env, color="#888", lw=0.6, label="onset strength")
    for bt in beat_times:
        ax.axvline(bt, color="#4a90e2", alpha=0.3, lw=0.6)
    for dt in db_times:
        ax.axvline(dt, color="#2ca02c", alpha=0.7, lw=1.0)
    for ms in bar_ms:
        ax.axvline(ms / 1000.0, color="#d62728", alpha=0.7, lw=0.8)
    ax.set_xlabel("time (s)")
    ax.set_title(
        f"{timeline.get('title','')} — {timeline.get('artist','')} | "
        f"downbeats (green) vs tab bars (red) | tempo ~{tempo:.0f} bpm, phase {phase}"
    )
    ax.set_xlim(0, env_times[-1])
    fig.tight_layout()
    fig.savefig(f"{outdir}/overlay.png", dpi=110)
    plt.close(fig)

    # --- report ---
    with open(f"{outdir}/report.csv", "w", encoding="utf-8") as f:
        f.write("bar,mappedMs,nearestBeatMs,beatResidualMs,nearestDownbeatMs,downbeatResidualMs\n")
        for b, ms, br, dr in zip(bars, bar_ms, beat_resid, db_resid):
            nbt = ms - br
            ndt = ms - dr
            f.write(f"{b['index']},{ms:.1f},{nbt:.1f},{br:.1f},{ndt:.1f},{dr:.1f}\n")

    print(json.dumps({
        "bars": len(bars),
        "audioTempo": tempo,
        "downbeatPhase": phase,
        "syncPoints": len(sync_points),
        "usingDrumsStem": bool(drums_path),
        "downbeatResidual": summarize(db_resid),
        "beatResidual": summarize(beat_resid),
    }))


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print("usage: validate.py <timeline.json> <audio> <syncpoints.json|-> <outdir> [drums]", file=sys.stderr)
        sys.exit(2)
    main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) > 5 else None)
