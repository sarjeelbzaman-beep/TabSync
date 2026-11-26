"""
TabSync auto-sync worker.

Aligns a tab timeline (bar boundaries + drum/note onsets, in ms) to a real
audio recording and emits per-bar sync points.

Design (simple-first, then advanced):

  * SIMPLE sync assumes the tab tempo is correct (scale = 1.0) and searches for
    the single best global offset. This is what the vast majority of tabs need.
    The offset is found by FFT cross-correlation of the audio's onset-peak mask
    against the tab's onset train - i.e. it directly maximises the fraction of
    tab onsets that land on a real audio peak - then refined to 1 ms.

  * ADVANCED sync additionally searches the tempo scale near 1.0 and adds a
    bounded, smoothed per-bar drift correction, so tabs whose BPM was rounded by
    Songsterr can still lock to the recording without a cumulative runaway.

  * Both are scored by "hit rate" (fraction of the tab's onsets landing on an
    audio onset peak) and reported as a z-score against a random-offset
    baseline, bucketed into good / fair / poor.

The tab's drum onsets are used as the reference when available (impulsive and
unambiguous); otherwise all note onsets, then bar starts, are used.

Usage: python analyze.py <timeline.json> <audio> [drums|-] [auto|simple|advanced]
Prints a single-line JSON result to stdout.
"""

import json
import sys

import numpy as np
import librosa
from scipy.signal import fftconvolve

SR = 22050
HOP = 512
GRID_MS = 5.0

# Tolerance for calling a tab onset "on" an audio peak.
HIT_TOL_MS = 50.0

# Global tempo-scale search range around 1.0.
SCALE_SPAN = 0.03
SCALE_STEPS = 61

# Offsets (where tab time 0 lands in the audio) below this are implausible and
# are excluded to suppress spurious correlation peaks in dense/repetitive audio.
MIN_OFFSET_MS = -2000.0

# Per-bar drift correction is bounded to this many ms (also capped at half a beat).
MAX_DRIFT_MS = 600.0

# Auto mode only promotes simple -> advanced when advanced wins the held-out
# hit-rate test by at least this fraction.
HELDOUT_MARGIN = 0.02


# --- Loading / features ----------------------------------------------------


def load_timeline(path):
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def pick_reference(timeline):
    """Return (ref_ms, drum_count, note_count) for alignment.

    Prefer drum onsets; fall back to note onsets; finally bar starts. Times are
    de-duplicated and sorted so chords/grace notes don't over-weight a beat.
    """
    drums = sorted({round(o["timeMs"], 2) for o in (timeline.get("drumOnsets") or [])})
    notes = sorted({round(o["timeMs"], 2) for o in (timeline.get("noteOnsets") or [])})
    if len(drums) >= 8:
        return np.asarray(drums, dtype=float), len(drums), len(notes)
    if len(notes) > 0:
        return np.asarray(notes, dtype=float), len(drums), len(notes)
    return np.asarray([b["startMs"] for b in timeline["bars"]], dtype=float), len(drums), len(notes)


def analysis_signal(y, drums_path):
    """Return the signal used for onset detection (isolated drums if present).

    Without a drums stem, emphasise percussive content so sustained guitars and
    vocals don't swamp the rhythmic alignment.
    """
    if drums_path:
        y_detect, _ = librosa.load(drums_path, sr=SR, mono=True)
        return y_detect, True
    return librosa.effects.percussive(y, margin=3.0), False


def onset_envelope_grid(y_detect):
    env = librosa.onset.onset_strength(y=y_detect, sr=SR, hop_length=HOP)
    env = np.asarray(env, dtype=np.float32)
    times_ms = librosa.frames_to_time(np.arange(len(env)), sr=SR, hop_length=HOP) * 1000.0
    if times_ms.size == 0:
        return np.zeros(1, dtype=np.float32), np.zeros(1), env
    grid = np.arange(0.0, times_ms[-1] + GRID_MS, GRID_MS)
    return np.interp(grid, times_ms, env).astype(np.float32), grid, env


def detect_peaks(env):
    peaks = librosa.onset.onset_detect(
        onset_envelope=env,
        sr=SR,
        hop_length=HOP,
        units="time",
        backtrack=False,
    )
    return np.sort(np.asarray(peaks, dtype=float) * 1000.0)


def build_hit_mask(n, peaks_ms, tol_ms=HIT_TOL_MS):
    mask = np.zeros(n, dtype=np.float32)
    for p in peaks_ms:
        a = max(0, int(round((p - tol_ms) / GRID_MS)))
        b = min(n - 1, int(round((p + tol_ms) / GRID_MS)))
        if b >= a:
            mask[a:b + 1] = 1.0
    return mask


# --- Scoring ---------------------------------------------------------------


def hit_rate(peaks_ms, ref_ms, scale, offset_ms, tol_ms=HIT_TOL_MS):
    """Fraction of (scaled+shifted) tab onsets landing within tol of a peak."""
    if peaks_ms.size == 0 or len(ref_ms) == 0:
        return 0.0
    mapped = np.asarray(ref_ms, dtype=float) * scale + offset_ms
    order = np.searchsorted(peaks_ms, mapped)
    dist = np.full(mapped.shape, np.inf)
    for k in (-1, 0):
        idx = np.clip(order + k, 0, len(peaks_ms) - 1)
        dist = np.minimum(dist, np.abs(peaks_ms[idx] - mapped))
    return float((dist <= tol_ms).mean())


def best_offset_fft(hit_mask, ref_ms, scale, min_offset_ms, max_offset_ms):
    """Best global offset for a given scale, via FFT cross-correlation.

    Returns (offset_ms, score) where score is the normalised correlation
    (fraction of in-range tab onsets that fall inside the hit mask).
    """
    n = len(hit_mask)
    idx = np.rint(np.asarray(ref_ms, dtype=float) * scale / GRID_MS).astype(int)
    idx = idx[(idx >= 0) & (idx < n)]
    if idx.size == 0:
        return 0.0, 0.0

    d = np.zeros(n, dtype=np.float32)
    np.add.at(d, idx, 1.0)

    corr = fftconvolve(hit_mask, d[::-1], mode="full")
    shift = n - 1
    lo = max(0, shift + int(round(min_offset_ms / GRID_MS)))
    hi = min(len(corr) - 1, shift + int(round(max_offset_ms / GRID_MS)))
    if hi < lo:
        return 0.0, 0.0
    k = lo + int(np.argmax(corr[lo:hi + 1]))
    return (k - shift) * GRID_MS, float(corr[k]) / float(idx.size)


def refine_offset(peaks_ms, ref_ms, scale, offset0, search_ms=250.0, step_ms=1.0):
    """Locally refine an offset to 1 ms by directly maximising the hit rate."""
    best_o = float(offset0)
    best_r = hit_rate(peaks_ms, ref_ms, scale, best_o)
    for o in np.arange(offset0 - search_ms, offset0 + search_ms + step_ms, step_ms):
        r = hit_rate(peaks_ms, ref_ms, scale, o)
        if r > best_r:
            best_r, best_o = r, float(o)
    return best_o, best_r


def confidence_z(peaks_ms, ref_ms, scale, best_offset_ms, span_ms, n_samples=400):
    """z-score of the best hit rate against random offsets in [0, span]."""
    if peaks_ms.size == 0 or len(ref_ms) == 0:
        return 0.0
    best = hit_rate(peaks_ms, ref_ms, scale, best_offset_ms)
    offsets = np.linspace(0.0, max(span_ms, 1.0), n_samples)
    vals = np.array([hit_rate(peaks_ms, ref_ms, scale, o) for o in offsets])
    sd = float(vals.std())
    if sd <= 1e-6:
        return 0.0
    return (best - float(vals.mean())) / sd


def estimate_audio_bpm(y):
    onset_env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    tempo, _ = librosa.beat.beat_track(onset_envelope=onset_env, sr=SR, hop_length=HOP)
    return float(np.atleast_1d(tempo)[0])


def level_for(z):
    if z >= 3.5:
        return "good"
    if z >= 2.0:
        return "fair"
    return "poor"


# --- Independent grid check (used to choose simple vs advanced) -------------


def hit_rate_mapped(mapped_ms, peaks_ms, tol_ms=HIT_TOL_MS):
    """Hit rate for onsets already mapped into audio time (supports per-bar drift)."""
    if peaks_ms.size == 0 or len(mapped_ms) == 0:
        return 0.0
    mapped = np.asarray(mapped_ms, dtype=float)
    order = np.searchsorted(peaks_ms, mapped)
    dist = np.full(mapped.shape, np.inf)
    for k in (-1, 0):
        idx = np.clip(order + k, 0, len(peaks_ms) - 1)
        dist = np.minimum(dist, np.abs(peaks_ms[idx] - mapped))
    return float((dist <= tol_ms).mean())


def bar_index_for(ref_ms, bars):
    starts = np.asarray([b["startMs"] for b in bars], dtype=float)
    idx = np.searchsorted(starts, np.asarray(ref_ms, dtype=float), side="right") - 1
    return np.clip(idx, 0, len(bars) - 1)


def map_with_drift(ref_ms, scale, offset_ms, drift, bars):
    bi = bar_index_for(ref_ms, bars)
    return np.asarray(ref_ms, dtype=float) * scale + offset_ms + drift[bi]


# --- Advanced: tempo scale + bounded per-bar drift --------------------------


def search_scale(hit_mask, ref_ms, peaks_ms, min_offset_ms, max_offset_ms):
    """Coarse FFT scale search, then exact-hit-rate refinement of the top few."""
    candidates = []
    for scale in np.linspace(1.0 - SCALE_SPAN, 1.0 + SCALE_SPAN, SCALE_STEPS):
        off, score = best_offset_fft(hit_mask, ref_ms, scale, min_offset_ms, max_offset_ms)
        candidates.append((score, float(scale), float(off)))
    candidates.sort(key=lambda c: c[0], reverse=True)

    best = None
    for _, scale, off in candidates[:5]:
        o, r = refine_offset(peaks_ms, ref_ms, scale, off, search_ms=200.0, step_ms=2.0)
        if best is None or r > best[2]:
            best = (scale, o, r)
    assert best is not None
    return best


def compute_drift(bars, ref_ms, scale, offset_ms, peaks_ms):
    """Per-bar drift deltas (ms) added on top of the global scale/offset line.

    Deltas are estimated independently per anchor window (so they don't wander
    cumulatively), smoothed, then clamped to half a beat so a bad window cannot
    produce a wild jump.
    """
    n_bars = len(bars)
    if n_bars < 3 or ref_ms.size == 0 or peaks_ms.size == 0:
        return np.zeros(n_bars)

    starts = np.asarray([b["startMs"] for b in bars], dtype=float)
    bar_dur = float(np.median(np.diff(starts))) if n_bars > 1 else 2000.0
    bar_dur = bar_dur if bar_dur > 1 else 2000.0
    search = min(MAX_DRIFT_MS, bar_dur / 2.0)

    window_bars = 8
    anchors = list(range(0, n_bars, window_bars))
    if anchors[-1] != n_bars - 1:
        anchors.append(n_bars - 1)

    deltas = []
    for a in anchors:
        lo = max(0, min(a - window_bars // 2, n_bars - window_bars))
        hi = min(n_bars, lo + window_bars)
        s, e = starts[lo], bars[hi - 1]["endMs"]
        seg = ref_ms[(ref_ms >= s) & (ref_ms < e)]
        if seg.size == 0:
            deltas.append(0.0)
            continue
        base_r = hit_rate(peaks_ms, seg, scale, offset_ms)
        best_d, best_r = 0.0, base_r
        for d in np.arange(-search, search + 1e-6, 5.0):
            r = hit_rate(peaks_ms, seg, scale, offset_ms + d)
            if r > best_r:
                best_r, best_d = r, float(d)
        deltas.append(best_d)

    deltas = np.asarray(deltas, dtype=float)
    # Median filter (3-wide) to kill isolated bad anchors.
    if deltas.size >= 3:
        padded = np.pad(deltas, (1, 1), mode="edge")
        deltas = np.median(
            np.vstack([padded[:-2], padded[1:-1], padded[2:]]), axis=0
        )

    drift = np.interp(np.arange(n_bars), anchors, deltas)
    return np.clip(drift, -search, search)


# --- Main ------------------------------------------------------------------


def main(timeline_path, audio_path, drums_path=None, method="auto"):
    timeline = load_timeline(timeline_path)
    bars = timeline["bars"]
    if not bars:
        raise SystemExit("timeline has no bars")

    ref_ms, n_drums, n_notes = pick_reference(timeline)
    tab_bpm = float(timeline.get("bpm") or 120)

    y, _sr = librosa.load(audio_path, sr=SR, mono=True)
    duration_ms = 1000.0 * len(y) / SR
    y_detect, using_drums = analysis_signal(y, drums_path)
    env, grid, raw_env = onset_envelope_grid(y_detect)
    n_env = len(env)
    peaks_ms = detect_peaks(raw_env)
    hit_mask = build_hit_mask(n_env, peaks_ms)

    audio_bpm = estimate_audio_bpm(y)
    max_offset_ms = duration_ms + 5000.0
    span_ms = max(duration_ms, 1.0)

    # --- SIMPLE: scale = 1.0, offset only. ---
    simple_offset, _ = best_offset_fft(hit_mask, ref_ms, 1.0, MIN_OFFSET_MS, max_offset_ms)
    simple_offset, _ = refine_offset(peaks_ms, ref_ms, 1.0, simple_offset)
    simple_z = confidence_z(peaks_ms, ref_ms, 1.0, simple_offset, span_ms)

    # --- ADVANCED: tempo scale + bounded per-bar drift. ---
    a_scale, a_off = 1.0, simple_offset
    adv_z = simple_z
    drift = np.zeros(len(bars), dtype=float)
    if method != "simple":
        a_scale, a_off, _ = search_scale(hit_mask, ref_ms, peaks_ms, MIN_OFFSET_MS, max_offset_ms)
        a_off, _ = refine_offset(peaks_ms, ref_ms, a_scale, a_off)
        adv_z = confidence_z(peaks_ms, ref_ms, a_scale, a_off, span_ms)
        drift = compute_drift(bars, ref_ms, a_scale, a_off, peaks_ms)

    # --- Choose simple vs advanced with a held-out hit-rate test. ---
    # Both models are (re)fit on 3/4 of the onsets and scored on the held-out 1/4,
    # so advanced's extra parameters only win if they generalise rather than
    # merely fitting the peaks they were optimised against.
    heldout = None
    if method == "auto" and ref_ms.size >= 16:
        keep = (np.arange(ref_ms.size) % 4) != 0
        ref_fit, ref_eval = ref_ms[keep], ref_ms[~keep]

        s_fit, _ = best_offset_fft(hit_mask, ref_fit, 1.0, MIN_OFFSET_MS, max_offset_ms)
        s_fit, _ = refine_offset(peaks_ms, ref_fit, 1.0, s_fit)
        s_eval = hit_rate_mapped(s_fit + ref_eval, peaks_ms)

        a_fit_scale, a_fit_off, _ = search_scale(hit_mask, ref_fit, peaks_ms, MIN_OFFSET_MS, max_offset_ms)
        a_fit_off, _ = refine_offset(peaks_ms, ref_fit, a_fit_scale, a_fit_off)
        a_fit_drift = compute_drift(bars, ref_fit, a_fit_scale, a_fit_off, peaks_ms)
        a_eval = hit_rate_mapped(
            map_with_drift(ref_eval, a_fit_scale, a_fit_off, a_fit_drift, bars), peaks_ms
        )
        heldout = {
            "simple": round(s_eval, 4),
            "advanced": round(a_eval, 4),
            "advancedScale": round(a_fit_scale, 5),
        }

    scale_meaningful = abs(a_scale - 1.0) > 0.0015
    drift_used = bool(np.any(np.abs(drift) > 1e-6))

    if method == "simple":
        chosen, conf_z = "simple", simple_z
    elif method == "advanced":
        chosen, conf_z = "advanced", adv_z
    else:
        if heldout is not None:
            promote = (
                (scale_meaningful or drift_used)
                and heldout["advanced"] >= heldout["simple"] + HELDOUT_MARGIN
            )
        else:
            promote = (scale_meaningful or drift_used) and adv_z >= simple_z + 0.3
        chosen, conf_z = ("advanced", adv_z) if promote else ("simple", simple_z)

    if chosen == "simple":
        f_scale, f_off, f_drift = 1.0, simple_offset, np.zeros(len(bars))
    else:
        f_scale, f_off, f_drift = a_scale, a_off, drift

    sync_points = [
        {"bar": bar["index"], "ms": round(f_off + f_scale * bar["startMs"] + float(f_drift[i]))}
        for i, bar in enumerate(bars)
    ]

    result = {
        "syncMethod": chosen,
        "simpleSync": round(simple_offset),
        "tabBpm": tab_bpm,
        "audioBpm": audio_bpm,
        "scale": round(f_scale, 6),
        "offsetMs": round(f_off, 1),
        "driftRangeMs": [round(float(f_drift.min()), 1), round(float(f_drift.max()), 1)],
        "simpleConfidenceZ": round(simple_z, 2),
        "advancedConfidenceZ": round(adv_z, 2),
        "confidenceZ": round(conf_z, 2),
        "confidenceLevel": level_for(conf_z),
        "heldOutHitRate": heldout,
        "usingDrumsStem": using_drums,
        "durationSeconds": round(duration_ms / 1000.0, 1),
        "referenceOnsets": int(ref_ms.size),
        "drumOnsets": n_drums,
        "noteOnsets": n_notes,
        "detectedPeaks": int(peaks_ms.size),
        "syncPoints": sync_points,
    }
    print(json.dumps(result))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(
            "usage: analyze.py <timeline.json> <audio> [drums|-] [auto|simple|advanced]",
            file=sys.stderr,
        )
        sys.exit(2)
    drums_arg = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    method_arg = sys.argv[4] if len(sys.argv) > 4 else "auto"
    main(sys.argv[1], sys.argv[2], drums_arg, method_arg)
