"""
TabSync auto-sync worker.

Aligns a tab timeline (bars + note/drum onsets, ms) to a real audio recording.

Strategy (simple-first):
  * SIMPLE sync first: assume the tab tempo is correct (scale = 1.0) and find
    only the single best offset. This is what almost every Songsterr tab needs.
  * If the simple result does not lock the drums well (low confidence), fall
    back to ADVANCED sync: search the tempo scale + add per-bar drift.

Both are scored by "hit-rate": the fraction of the tab's drum hits that land on
real audio onset peaks, computed as an FFT correlation profile (so the offset is
chosen by directly optimising that objective). A z-score vs. a random baseline
gives the confidence.

Usage: python analyze.py <timeline.json> <audio.mp3> [drums-stem]
Prints a JSON result to stdout.
"""

import json
import sys

import numpy as np
import librosa
from scipy.signal import fftconvolve

GRID_MS = 5.0
HOP = 512
SCALE_SPAN = 0.03
SCALE_STEPS = 25
HIT_TOL_MS = 45.0
# The simple (offset-only) sync is the default. It is only demoted to advanced
# when it is weak AND advanced is *clearly* better.
SIMPLE_Z_THRESHOLD = 2.5
ADV_Z_MARGIN = 1.0


def load_timeline(path):
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def build_env_grid(y, sr):
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    times = librosa.frames_to_time(
        np.arange(len(onset_env)), sr=sr, hop_length=HOP
    ) * 1000.0
    grid = np.arange(0.0, times[-1] + GRID_MS, GRID_MS)
    return np.interp(grid, times, onset_env), GRID_MS, onset_env


def pick_reference_times(timeline):
    notes = [o["timeMs"] for o in timeline.get("noteOnsets") or []]
    drums = [o["timeMs"] for o in timeline.get("drumOnsets") or []]
    if notes:
        return notes + drums
    if drums:
        return drums
    return [b["startMs"] for b in timeline["bars"]]


def score_alignment(env, ref_ms, scale, offset_ms):
    idx = np.rint((np.asarray(ref_ms) * scale + offset_ms) / GRID_MS).astype(int)
    idx = idx[(idx >= 0) & (idx < len(env))]
    if idx.size == 0:
        return -1e9
    return float(env[idx].sum())


def hit_rate(peaks_ms, verify_ms, scale, offset_ms, tol_ms=HIT_TOL_MS):
    if peaks_ms.size == 0 or len(verify_ms) == 0:
        return 0.0
    mapped = np.asarray(verify_ms) * scale + offset_ms
    order = np.searchsorted(peaks_ms, mapped)
    dist = np.full(mapped.shape, np.inf)
    for k in (-1, 0, 1):
        idx = np.clip(order + k, 0, len(peaks_ms) - 1)
        dist = np.minimum(dist, np.abs(peaks_ms[idx] - mapped))
    return float((dist <= tol_ms).mean())


def confidence_z(peaks_ms, verify_ms, scale, best_offset_ms, n_samples=200):
    if peaks_ms.size == 0 or len(verify_ms) == 0:
        return 0.0
    best = hit_rate(peaks_ms, verify_ms, scale, best_offset_ms)
    span = float(peaks_ms[-1]) if peaks_ms.size else 1.0
    vals = np.array([
        hit_rate(peaks_ms, verify_ms, scale, o)
        for o in np.linspace(0.0, span, n_samples)
    ])
    sd = float(vals.std())
    return (best - float(vals.mean())) / sd if sd > 1e-6 else 0.0


def estimate_audio_bpm(y, sr):
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, _ = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr)
    return float(np.atleast_1d(tempo)[0])


def level_for(z):
    if z >= 3.5:
        return "good"
    if z >= 2.0:
        return "fair"
    return "poor"


def main(timeline_path, audio_path, drums_path=None, method="auto"):
    timeline = load_timeline(timeline_path)
    ref_ms = pick_reference_times(timeline)

    y, sr = librosa.load(audio_path, sr=22050, mono=True)
    y_detect = y
    if drums_path:
        y_detect, _ = librosa.load(drums_path, sr=22050, mono=True)
    else:
        # No isolated drums stem: emphasize percussive content so the drum-based
        # alignment isn't swamped by sustained guitars/vocals.
        y_detect = librosa.effects.percussive(y_detect, margin=3.0)
    env, grid_ms, raw_env = build_env_grid(y_detect, sr)
    peaks_ms = librosa.onset.onset_detect(
        onset_envelope=raw_env, sr=sr, hop_length=HOP, units="time"
    ) * 1000.0

    tab_bpm = float(timeline.get("bpm") or 120)
    audio_bpm = estimate_audio_bpm(y, sr)

    bars = timeline["bars"]
    n_bars = len(bars)
    drum_onsets_ms = np.asarray([o["timeMs"] for o in timeline.get("drumOnsets") or []])
    verify_ref = drum_onsets_ms if drum_onsets_ms.size >= 4 else np.asarray(ref_ms)

    n_env = len(env)
    HIT = np.zeros(n_env, dtype=np.float32)
    for p in peaks_ms:
        a = max(0, int(round((p - HIT_TOL_MS) / grid_ms)))
        b = min(n_env - 1, int(round((p + HIT_TOL_MS) / grid_ms)))
        if b >= a:
            HIT[a:b + 1] = 1.0

    # A real offset (where the tab's bar 0 lands in the audio) is essentially
    # never negative, so constrain the search. This kills the spurious negative
    # peaks that a dense/repetitive onset envelope produces.
    MIN_OFFSET_MS = -1500.0
    MAX_OFFSET_MS = n_env * grid_ms + 5000.0

    def best_offset_for_scale(scale):
        d = np.zeros(n_env, dtype=np.float32)
        idxs = np.rint(verify_ref * scale / grid_ms).astype(int)
        idxs = idxs[(idxs >= 0) & (idxs < n_env)]
        if idxs.size == 0:
            return 0.0, 0.0
        np.add.at(d, idxs, 1.0)
        corr = fftconvolve(HIT, d[::-1], mode="full")
        shift = n_env - 1
        lo = max(0, shift + int(round(MIN_OFFSET_MS / grid_ms)))
        hi = min(len(corr) - 1, shift + int(round(MAX_OFFSET_MS / grid_ms)))
        k = lo + int(np.argmax(corr[lo:hi + 1]))
        off_ms = (k - shift) * grid_ms
        return off_ms, float(corr[k]) / idxs.size

    # --- SIMPLE: scale = 1.0, find the offset only. ---
    simple_offset, _ = best_offset_for_scale(1.0)
    simple_z = confidence_z(peaks_ms, verify_ref, 1.0, simple_offset)

    # --- ADVANCED: search the tempo scale, then bounded cumulative drift. ---
    a_scale, a_off = 1.0, simple_offset
    a_deltas = np.zeros(n_bars)
    adv_z = 0.0
    if method != "simple":
        best = None
        for scale in np.linspace(1 - SCALE_SPAN, 1 + SCALE_SPAN, SCALE_STEPS):
            off_ms, hr = best_offset_for_scale(scale)
            if best is None or hr > best[2]:
                best = (float(scale), float(off_ms), float(hr))
        a_scale, a_off, _ = best

        fine = None
        for sc in np.linspace(a_scale - 0.004, a_scale + 0.004, 17):
            for off in np.arange(a_off - 300, a_off + 301, 25):
                hr = hit_rate(peaks_ms, verify_ref, sc, off)
                if fine is None or hr > fine[2]:
                    fine = (sc, off, hr)
        if fine is not None:
            a_scale, a_off = fine[0], fine[1]

        onset_times = np.asarray([o["timeMs"] for o in (timeline.get("drumOnsets") or timeline.get("noteOnsets") or [])])
        if onset_times.size > 0 and n_bars > 1:
            window_bars = 8
            anchors = list(range(0, n_bars, window_bars))
            if anchors[-1] != n_bars - 1:
                anchors.append(n_bars - 1)
            numerator = bars[0].get("numerator") or 4
            bar_dur = bars[1]["startMs"] - bars[0]["startMs"]
            search = min(1000.0, (bar_dur / max(1, numerator)) / 2.0)
            prev_off = a_off
            anchor_deltas = []
            for a in anchors:
                lo = max(0, min(a - window_bars // 2, n_bars - window_bars))
                hi = min(n_bars, lo + window_bars)
                s, e = bars[lo]["startMs"], bars[hi - 1]["endMs"]
                bo = onset_times[(onset_times >= s) & (onset_times < e)]
                if bo.size == 0:
                    anchor_deltas.append(prev_off - a_off)
                    continue
                best_d, best_s = 0.0, -1e18
                for d in np.arange(-search, search + 1, 5.0):
                    sc = score_alignment(env, bo, a_scale, prev_off + d)
                    if sc > best_s:
                        best_s, best_d = sc, float(d)
                off_i = prev_off + best_d
                prev_off = off_i
                anchor_deltas.append(off_i - a_off)
            a_deltas = np.interp(np.arange(n_bars), anchors, anchor_deltas)
        adv_z = confidence_z(peaks_ms, verify_ref, a_scale, a_off)

    # --- Choose the method. ---
    if method == "simple":
        chosen, conf_z = "simple", simple_z
    elif method == "advanced":
        chosen, conf_z = "advanced", adv_z
    else:
        # auto: default to SIMPLE; only promote when simple is weak AND the tab
        # tempo genuinely differs AND advanced is clearly better.
        scale_is_negligible = abs(a_scale - 1.0) < 0.0015
        if simple_z >= SIMPLE_Z_THRESHOLD or scale_is_negligible:
            chosen, conf_z = "simple", simple_z
        elif adv_z >= simple_z + ADV_Z_MARGIN:
            chosen, conf_z = "advanced", adv_z
        else:
            chosen, conf_z = "simple", simple_z

    if chosen == "simple":
        f_scale, f_off, f_deltas = 1.0, simple_offset, np.zeros(n_bars)
    else:
        f_scale, f_off, f_deltas = a_scale, a_off, a_deltas

    sync_points = []
    for i, bar in enumerate(bars):
        audio_ms = f_off + f_scale * bar["startMs"] + float(f_deltas[i])
        sync_points.append({"bar": bar["index"], "ms": round(audio_ms)})

    result = {
        "syncMethod": chosen,
        "simpleSync": round(simple_offset),
        "tabBpm": tab_bpm,
        "audioBpm": audio_bpm,
        "scale": f_scale,
        "offsetMs": round(f_off, 1),
        "driftRangeMs": [round(float(f_deltas.min()), 1), round(float(f_deltas.max()), 1)],
        "simpleConfidenceZ": round(simple_z, 2),
        "advancedConfidenceZ": round(adv_z, 2),
        "confidenceZ": round(conf_z, 2),
        "confidenceLevel": level_for(conf_z),
        "usingDrumsStem": bool(drums_path),
        "syncPoints": sync_points,
    }
    print(json.dumps(result))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("usage: analyze.py <timeline.json> <audio> [drums|-] [auto|simple|advanced]", file=sys.stderr)
        sys.exit(2)
    drums_arg = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    method_arg = sys.argv[4] if len(sys.argv) > 4 else "auto"
    main(sys.argv[1], sys.argv[2], drums_arg, method_arg)
