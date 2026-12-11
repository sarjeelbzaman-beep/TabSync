# TabSync — Sync Engine Review & Research Dossier

> **Status:** prepared _before_ the planned sync-engine rehaul. Describes the **current** implementation as it exists in this repo, the known failure modes (especially _"the audio plays from the start
> but the tab doesn't"_), a survey of existing tools we could port/reuse, independent LLM reviews, a proposed simpler-yet-robust design, and an evaluation plan.
>
> Companion files: `README.md` (user-facing), `sync/worker/analyze.py` (engine), `backend/sync/auto-sync.ts` (orchestration), `sync/worker/validate.py` (harness).

---

## 1. Project summary

**TabSync** is a self-hosted guitar/bass **tab player and practice tool that syncs a tab to a real recording**. Give it a Songsterr link, it fetches the tab, finds the audio (Spotify or YouTube),
works out the timing, and locks them together — playable in the browser or exported as a single Guitar Pro file.

It is a fork of **It's MyTabs** (louislam, MIT): the tab rendering (alphaTab), the player, the MIDI synth, the source separation, and the web UI come from upstream. TabSync adds the tab-acquisition,
audio-acquisition, **sync engine**, export, and practice layers.

### 1.1 Stack & layout

| Layer                              | Technology                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| Backend                            | Deno + Hono (`backend/main.ts`), SQLite/KV for app data                               |
| Frontend                           | Vue 3 + alphaTab (`frontend/src`)                                                     |
| Tab parsing / rendering / playback | alphaTab **1.8.4**                                                                    |
| Sync worker                        | Python 3.10+ (`sync/worker/`), `librosa`, `numpy`, `scipy`, `soundfile`, `matplotlib` |
| Audio acquisition                  | `yt-dlp` (YouTube), `spotdl` (Spotify), `ffmpeg`                                      |
| Source separation                  | Demucs ONNX (`backend/converter.ts`, `separate.ts`) → bass / drums / guitar stems     |

Per-song data lives under `data/tabs/<id>/`: `tab.gp`, the audio `<name>.mp3` (+ separated `*_drums.ogg`, `*_bass.ogg`, `*_guitar.ogg`), and `config.json` holding the audio list and the **sync
points**.

### 1.2 The end-to-end sync pipeline

```
Songsterr URL ──▶ backend/songsterr/import-tab.ts ──▶ tab.gp
                                                      │
YouTube/Spotify search ──▶ audio-import.ts ──▶ data/tabs/<id>/<name>.mp3
                                                      │
                     (optional) Demucs ──▶ <name>_drums.ogg
                                                      │
        alphaTab timeline.ts ──▶ timeline.json ──▶ analyze.py (Python) ──▶ sync points
                                                      │
                                        auto-sync.ts persists to config.json
                                                      │
                     Playback: Tab.vue applies alphaTab flat sync points
                     Export:   export-gp.ts embeds audio + sync points into .gp
```

---

## 2. Sync data model & format

Each audio entry in `config.json` (and each YouTube entry) stores:

```jsonc
{
  "filename": "Master of Puppets (Remastered).mp3",
  "syncMethod": "simple" | "advanced",
  "simpleSync": 0,          // ms, used when syncMethod == "simple"
  "advancedSync": ""        // newline-separated \sync lines, used when "advanced"
}
```

### 2.1 alphaTab sync points (the output contract)

`advancedSync` is a list of alphaTab sync directives:

```
\sync <barIndex> <barOccurrence> <millisecondOffset> [barPosition 0..960]
```

- `barIndex` — 0-based master-bar index.
- `barOccurrence` — which repeat pass this point applies to (`0` = first pass).
- `millisecondOffset` — **absolute position in the audio track, in ms** (per alphaTab's `SyncPointData`/`FlatSyncPoint`). This is _not_ a delta.
- `barPosition` — position within the bar, 0–960 ratio ticks.

alphaTab **linearly interpolates** between sync points using the score's synth timeline. So the _first_ sync point (bar 0) defines where the tab starts in the audio, and subsequent points define
drift/tempo.

### 2.2 How playback consumes it

`frontend/src/pages/Tab.vue`:

```js
// simple mode → a SINGLE sync point, at bar 0
simpleSync(offset) {
    const syncPoints = [
        { barIndex: 0, barOccurence: 0, barPosition: 0, millisecondOffset: offset },
    ];
    this.api.score.applyFlatSyncPoints(syncPoints);
}

// advanced mode → one point per bar, parsed from the \sync text
advancedSync(text) {
    this.api.score.applyFlatSyncPoints(convertAlphaTexSyncPoint(text));
}
```

**Consequence:** _simple mode applies exactly one anchor (bar 0) and then relies on the tab's internal tempo map._ If the tab's BPM is rounded (common on Songsterr), the tab drifts against the audio
bar-by-bar — which is the entire reason advanced mode exists. This matches the maintainer's model: _simple = one offset, play both together; advanced = same + gentle drift correction._

### 2.3 Export

`backend/export-gp.ts` parses `advancedSync`, embeds the mp3 as an alphaTab `BackingTrack`, calls `score.applyFlatSyncPoints(...)`, and writes a GP7 file that opens in Guitar Pro 8 with the audio
locked to the tab.

---

## 3. Current engine, mechanism by mechanism

Implementation: **`sync/worker/analyze.py`** (Python, librosa). Orchestration: **`backend/sync/auto-sync.ts`**, which builds the inputs and persists the result.

### 3.1 Inputs

- A **timeline JSON** built by `backend/songsterr/timeline.ts` via alphaTab's `MidiFileGenerator`:
  - `bars[]`: `{ index, startMs, endMs, numerator, denominator }`
  - `bpm`, `ticksPerQuarter`, `hasRepeats`
  - `drumOnsets[]`, `noteOnsets[]`: `{ timeMs, durationMs, velocity, midi, channel }` (percussion = MIDI channel 9)
- The **audio** (mp3), plus an optional isolated **drums stem** `<name>_drums.ogg` produced by the Demucs separator.

> ⚠️ **Repeats are _not_ expanded.** `bars[]` is the master-bar list; when a repeat exists, the note/drum onsets produced by the MIDI generator may span the performed order, while the bar list does
> not. `hasRepeats` is surfaced to the UI as a warning only. `barOccurrence` is always emitted as `0`.

### 3.2 Constants

| Constant                     | Value     | Meaning                                                 |
| ---------------------------- | --------- | ------------------------------------------------------- |
| `SR`                         | 22050     | sample rate                                             |
| `HOP`                        | 512       | STFT hop                                                |
| `GRID_MS`                    | 5.0       | onset-envelope resampling grid                          |
| `HIT_TOL_MS`                 | 50.0      | "tab onset is on an audio peak" tolerance               |
| `SCALE_SPAN` / `SCALE_STEPS` | 0.03 / 61 | tempo-scale search (±3%)                                |
| `MIN_OFFSET_MS`              | −2000     | lower bound on the global offset                        |
| `MAX_DRIFT_MS`               | 600       | per-anchor drift bound (also ≤ half a beat)             |
| `HELDOUT_MARGIN`             | 0.02      | auto: min held-out hit-rate gain to promote to advanced |

### 3.3 Feature extraction

1. Load audio mono @ 22050 Hz.
2. Pick the **detection signal**: the Demucs **drums stem** if present, else `librosa.effects.percussive(y)` (HPSS) to emphasise transients.
3. `librosa.onset.onset_strength` → interpolate onto a **5 ms grid**.
4. `librosa.onset.onset_detect` → `peaks_ms` (audio onset-peak times).
5. Build a **binary hit mask**: `1` within ±50 ms of each peak.

### 3.4 Reference (the "tab side")

`pick_reference()` chooses, in order of preference:

1. **Drum onsets** (if ≥ 8) — de-duplicated to whole-time set.
2. **All note onsets** (fallback when few/no drums).
3. **Bar starts** (last resort).

Times are de-duplicated and sorted. **Velocity and MIDI pitch are discarded.**

### 3.5 SIMPLE mode — one global offset

- Fix tempo `scale = 1.0`.
- Search the offset by **FFT cross-correlation** of the binary hit mask against a sparse impulse train built from the reference onsets: `best_offset_fft()` computes
  `corr = fftconvolve(hit_mask, train[::-1])` and takes the argmax within `[MIN_OFFSET_MS, duration + 5000]`.
- The score at the argmax is the fraction of reference onsets that fall inside the mask ("hit rate").
- Refine ±250 ms at 1 ms steps with `refine_offset()`.

### 3.6 ADVANCED mode — tempo scale + bounded drift

- Coarse **tempo-scale search** over 61 steps in `[0.97, 1.03]`, each scored by the FFT method; the top 5 get an exact hit-rate refinement.
- **Per-anchor drift**: every 8 bars, take the reference onsets in the window and find the local offset `d ∈ [−search, +search]` (`search ≤ 600 ms` and ≤ half a beat) maximizing the window hit rate.
- **Median-filter** the anchor deltas (3-wide), interpolate to every bar, **clamp** to `±search`.
- Final per-bar time: `offset + scale·bar.startMs + drift[bar]`.

### 3.7 AUTO selection (the "which method" decision)

- Split the reference onsets into **fit (¾)** and **held-out (¼)** by index parity.
- Re-fit both models on the fit set; score each on the held-out set (`hit_rate_mapped`, which supports per-bar drift for advanced).
- Promote simple → advanced only if advanced's held-out hit rate is at least `HELDOUT_MARGIN` (2 pts) higher **and** the scale/drift is non-trivial.
- Fallback (too few onsets): promote if `adv_z ≥ simple_z + 0.3`.

### 3.8 Confidence

`confidence_z()` computes the z-score of the best hit rate against hit rates at 400 evenly spaced random offsets; bucketed `good ≥ 3.5`, `fair ≥ 2.0`, else `poor`. The backend turns the result into
`syncMethod`, `simpleSync`, `advancedSync` and returns diagnostics (`confidenceZ`, `driftRangeMs`, `heldOutHitRate`, `detectedPeaks`, `usingDrumsStem`, …).

---

## 4. Current capabilities (what it does well)

- **Zero-config after setup:** `deno task setup-sync` builds the worker venv; tool resolution finds `yt-dlp`/`spotdl`/`ffmpeg`/`python` even off `PATH`.
- **Simple-first workflow** with an automatic, principled simple↔advanced choice (held-out test) rather than always trusting the raw correlation.
- **Bounded, smoothed drift** for rounded-BPM tabs, avoiding cumulative runaway.
- **Uses the separator's drums stem** when present (clean transients).
- **Confidence + diagnostics** surfaced in the UI; warns on tabs with repeats.
- **Self-contained output**: alphaTab sync points that also export to GP8.

---

## 5. Known limitations & failure taxonomy

The user-reported symptom — _"sometimes the audio is correct from the beginning, but the tab doesn't start from the beginning of the song"_ — is the most predictable failure of a **whole-track,
shift-only correlation** search. It is **not primarily a DSP-precision problem**; it is an **anchoring/structural** problem. Failure classes:

| #  | Class                                          | Cause                                                                                                                                                                                | Symptom                                                                                   |
| -- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 1  | **Off-by-N bars (periodicity aliasing)**       | A drum-onset train is a near-regular grid; FFT correlation yields a _comb_ of near-equal peaks spaced by beat/bar. The global argmax is only defined **modulo the bar**.             | Tab starts a bar (or several) early/late; a wrong offset scores as well as the right one. |
| 2  | **No start anchor / intro not modelled**       | Nothing forces bar 0 to the first musical event. A later section (chorus) can match the opening pattern better. Tabs often omit the intro; recordings often have count-ins/lead-ins. | Bar 0 pinned mid-song, or to the wrong candidate.                                         |
| 3  | **Negative / out-of-range offsets**            | `millisecondOffset` is an _absolute_ audio ms, but the engine allows `offset ≥ −2000` and drift can push bar 0 below 0.                                                              | Bars collapse to t≈0 or a broken seek; "tab isn't at the start".                          |
| 4  | **Non-monotonic bar times**                    | Median-filter + interpolation of free per-anchor drift can produce backward bar times.                                                                                               | alphaTab interpolates through a bad point → local jumps.                                  |
| 5  | **Repeats unexpanded / `occurrence` always 0** | Master bars aren't unfolded; performed onsets vs. notated bars mismatch.                                                                                                             | Right for the first pass, wrong after a repeat — _unfixable_ by any global offset.        |
| 6  | **Tempo octave errors**                        | Songsterr BPM can be half/double the real tempo; ±3% scale cannot express 0.5×/2×.                                                                                                   | Looks like systematic drift + wrong start.                                                |
| 7  | **Feature brittleness**                        | Binary onset mask, HPSS fallback leaks harmonic/vocal energy in dense/distorted mixes; de-dup discards velocity.                                                                     | Broad correlation peak; spurious picks; confident-wrong.                                  |
| 8  | **Confidence is not start-aware**              | z-score vs _random_ offsets is high for any self-similar shift, including off-by-a-bar.                                                                                              | "good" confidence on a wrong start.                                                       |
| 9  | **MP3 decoder delay**                          | Untrimmed gapless info → ~25–50 ms constant bias.                                                                                                                                    | Small constant offset (not the bar-level bug).                                            |
| 10 | **Reference density swap**                     | Falling back from drums → all notes → bar starts silently changes the template's periodicity. "Bar starts" is a pure grid ⇒ guaranteed aliasing.                                     | Unstable offsets on drumless tabs.                                                        |

**Root cause of #1/#2 in one line:** _the engine optimises "fraction of tab onsets on any audio peak" over the whole song, which is invariant to shifting by a bar when the groove repeats, and has no
prior that bar 0 belongs at the start._

---

## 6. Research: existing tools we could port / reuse

Licenses verified where noted; **several "obvious" MIR libraries are not shippable commercially** — flagged.

### 6.1 Beat / downbeat / onset (get the bar phase — fixes aliasing)

| Tool                                 | Author / URL                                      | License                                 | What it does                                                                                                      | Fit                                                                                                              |
| ------------------------------------ | ------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Beat This!**                       | CPJKU — `github.com/CPJKU/beat_this` (ISMIR 2024) | **MIT (code + weights)**                | SOTA joint **beat + downbeat + meter**, no DBN post-processing, CPU-runnable.                                     | **The missing downbeat/bar-phase signal.** Anchor tab bar starts to detected downbeats; kills off-by-N aliasing. |
| **librosa**                          | McFee et al. — `librosa.org`                      | **ISC**                                 | Onset strength, `beat_track`, PLP, **subsequence DTW** (`sequence.dtw(subseq=True)`), `chroma_cqt`/`chroma_cens`. | Already a dependency — implement much of the redesign **without new deps**.                                      |
| **BeatNet / BeatNet+**               | Heydari et al. — `github.com/mjhydri/BeatNet`     | CC BY 4.0                               | CRNN + particle-filter beat/downbeat/meter.                                                                       | Alternative downbeat source.                                                                                     |
| **madmom**                           | CPJKU — `github.com/CPJKU/madmom`                 | Code BSD-ish; **models CC BY-NC-SA** ⚠️ | Classic DBN/RNN beat/downbeat/onset pipelines.                                                                    | Great reference, but **don't ship the pretrained models**; unmaintained.                                         |
| **Essentia** (`RhythmExtractor2013`) | MTG-UPF — `essentia.upf.edu`                      | **AGPL-3.0** ⚠️                         | Fast beat/downbeat + HPCP chroma.                                                                                 | Only if AGPL is acceptable.                                                                                      |
| **aubio**                            | `aubio.org`                                       | **GPL-3.0** ⚠️                          | Onset/beat/pitch.                                                                                                 | Avoid for closed distribution.                                                                                   |

### 6.2 Alignment / DTW / score-to-audio

| Tool             | Author / URL                                                               | License        | What it does                                                                                                                                           | Fit                                                                                                             |
| ---------------- | -------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **Sync Toolbox** | Müller group — `github.com/groupmm/synctoolbox` (JOSS 2021)                | **MIT**        | Reference pipelines: DTW, **subsequence DTW**, **multiscale/overlapping DTW**, **audio↔score** sync, CENS/HPCP features.                               | Replace the FFT correlator with principled score↔audio DTW; subsequence DTW handles intros absent from the tab. |
| **libfmp**       | Müller & Zalkow — `github.com/meinardmueller/libfmp`                       | **MIT**        | Teaching-grade reference code (DTW, subsequence DTW, chroma, structure). NumPy/SciPy/librosa only.                                                     | Lightest path to a correct implementation.                                                                      |
| **Parangonar**   | S. D. Peter, JKU — `github.com/sildater/parangonar`                        | **Apache-2.0** | Symbolic score↔performance alignment (`DualDTWNoteMatcher`), `AudioToScoreMatcher`, **`RepeatIdentifier`**, anchor-point matching, real-time trackers. | The closest turnkey engine; also infers **repeat structure**.                                                   |
| **partitura**    | CPJKU — `github.com/CPJKU/partitura`                                       | **Apache-2.0** | Symbolic I/O, note arrays, **`unfold_part_maximal`** to expand repeats/jumps, match-file I/O.                                                          | How to populate `barOccurrence` correctly.                                                                      |
| **Matchmaker**   | Park / Cancino-Chacón et al. — `github.com/carloscancinochacon/matchmaker` | check repo     | Real-time (online) score following: OLTW + HMM.                                                                                                        | Only if we ever want live following.                                                                            |
| **timetoalign**  | Tilburg — `timetoalign` (TISMIR 2026)                                      | MIT            | Typed timelines, cross-modal alignment, loaders for audio/MusicXML/CSV.                                                                                | Conceptual reference.                                                                                           |

### 6.3 Audio→MIDI / pitch (align without a drums stem)

| Tool            | Author / URL                                | License        | What it does                                                                              | Fit                                                                                                     |
| --------------- | ------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Basic Pitch** | Spotify — `github.com/spotify/basic-pitch`  | **Apache-2.0** | Lightweight, instrument-agnostic polyphonic **audio→MIDI** (+ pitch bends), CPU-friendly. | Primary **no-drums fallback**: transcribe the guitar/bass stems, align by **pitch/chroma**, not onsets. |
| **CREPE**       | Kim et al. — `github.com/marl/crepe`        | MIT (check)    | Monophonic pitch tracking (basis of Basic Pitch).                                         | Bass-line alignment.                                                                                    |
| **Demucs**      | Meta — `github.com/facebookresearch/demucs` | **MIT**        | Source separation (already used). **htdemucs_6s** adds a dedicated **guitar** stem.       | Better isolation of the tabbed instrument → better pitch alignment.                                     |

### 6.4 Structure / repeats / intro

| Tool                                                                  | Author / URL                                | License    | Fit                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| **All-In-One**                                                        | mir-aidj — `github.com/mir-aidj/all-in-one` | MIT (code) | Joint beat/downbeat/tempo/**functional structure** — repeat/segment reconciliation + intro detection. |
| **MSAF**                                                              | urinieto — `github.com/urinieto/msaf`       | BSD-family | Lighter structural segmentation.                                                                      |
| **"Just Label the Repeats for In-The-Wild Audio-to-Score Alignment"** | Bukey/Feffer/Donahue, ISMIR 2024            | paper      | Semi-automatic anchor workflow for repeat handling.                                                   |
| **Nakamura AudioScofo**                                               | arXiv 1512.07748                            | paper/code | Score following with arbitrary repeats/skips.                                                         |

### 6.5 Product precedents (how the pros do it)

| Product                                     | Method (per public docs)                                                                                                                                                            | Takeaway                                                                               |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **GoPlayAlong 4/5**                         | Auto "detect beats + match notes"; **manual 2–5 sync points then auto-fill**; documents failure when tabs have extra bars/wrong repeat counts.                                      | Auto first, then **anchors + auto-fill** as the escape hatch.                          |
| **Guitar Pro 8**                            | Not discovery: **global "padding" offset + manual bar sync points**; assumes tab BPM ≈ audio BPM.                                                                                   | Output contract we already target; user anchors matter.                                |
| **alphaTab Media-Sync Editor** (our format) | Manual waveform-guided; auto-creates points at first/last bar + tempo changes; per-point **`syncTime`** (audio) + **`synthTick`** + **`masterBarOccurence`**; linear interpolation. | Emit **absolute `syncTime`**, honor **occurrence**, add a point at every tempo change. |
| **Soundslice**                              | **Two modes:** "Detect beats" (audio-only) vs **"Sync with notation"** (aligns _notation_ using **harmonic content**, not drums).                                                   | The two-mode split is right; **notation-aware sync is pitch-based**.                   |
| **Rocksmith**                               | Authored beat/section markers on a clean multitrack.                                                                                                                                | Even with stems, humans author anchors.                                                |
| **MuseScore / TuxGuitar**                   | No arbitrary-recording auto-align.                                                                                                                                                  | Not a model to port.                                                                   |

### 6.6 Domain tools (closed, for reference only)

GoPlayAlong, Soundslice, Melodyne, RipX, Moises, Chordify, Songscription, klang.io Guitar2Tabs, MTrackAlign — closed-source; useful only as UX/behaviour references.

---

## 7. Independent LLM reviews (synthesized)

Two independent reviews were run against the current engine. Both converged strongly; differences are noted.

### 7.1 Where both agree

1. **The core mechanism is the bug.** Whole-track, shift-only FFT correlation of a **binary** peak mask against a near-periodic onset train is **ambiguous modulo a bar**. It is the direct cause of
   _"tab doesn't start at the beginning."_
2. **Anchor to bar phase (downbeats), not an onset comb.** Add a real downbeat/bar-phase signal (**Beat This!**, MIT) and/or a **prior toward the song start / bounded intro window**, so the chorus
   can't win.
3. **Enforce physical constraints:** `bar 0 ≥ 0`, strictly increasing bar times, reject non-monotonic output. **Delete the −2000 ms clamp** (real count-ins/lead-ins exceed 2 s).
4. **Expand repeats and populate `barOccurrence`** (partitura `unfold_part_maximal` / parangonar `RepeatIdentifier`). Without it, some songs can **never** be right.
5. **Use pitch/chroma when there's no drums stem.** The current "HPSS only" fallback is backwards for the common case; Soundslice explicitly uses harmony, not drums. **Basic Pitch** (Apache-2.0) +
   chroma/CENS is the fix.
6. **Reuse permissive libraries instead of bespoke DSP:** Beat This! (MIT), librosa (ISC), Sync Toolbox (MIT), partitura (Apache-2.0), parangonar (Apache-2.0), Basic Pitch (Apache-2.0), Demucs (MIT).
   **Avoid shipping** madmom _models_ (CC BY-NC-SA), Essentia (AGPL), aubio (GPL).
7. **Adopt the industry escape hatch:** _auto-guess a few anchors → let the user nudge → auto-fill the rest_ (GoPlayAlong / alphaTab pattern). It doubles as the ground-truth labeling tool.
8. **Confidence must be start/ambiguity aware.** A z-score vs _random_ offsets can be "good" while off-by-a-bar. Use **peak-to-sidelobe** ("best vs. best offset ≥ 1 bar away") or calibrate against
   ground truth.
9. **Validate objectively** with a frozen corpus and the right metrics — especially **bar-0 error** and **post-repeat error**.

### 7.2 Reviewer A — MIR/algorithm emphasis (distinct points)

- **Multi-band drums template.** On a drums stem, split **kick (<~150 Hz)**, **snare (~150 Hz–2 kHz)**, **hats (>~2 kHz)** into separate normalized onset envelopes and match with **velocity
  weighting** instead of one binary mask.
- **Prefer alphaTab's MIDI export** as the reference (velocity, channels, exact times) over ad-hoc drum onsets.
- **ADVANCED = subsequence DTW, monotone by construction** — then delete the median filter, interpolation, and ±half-beat clamp (which hide real tempo changes). Use **isotonic regression (PAVA)** to
  enforce monotonicity, then snap to the nearest correct-band onset.
- **Tempo-octave detection** via median tab bar interval vs median audio downbeat interval (flag ~0.5×/2×).
- **Confidence = peak-to-sidelobe ratio** = `score(best) − score(best ≥ 1 bar away)`.
- **Synthetic corpus as the primary regression suite:** render tabs to audio at known tempo, then inject controlled perturbations (silent intro of N s, ±3% stretch, dense mix, mp3 re-encode, repeat
  playback).

### 7.3 Reviewer B — product/architecture emphasis (distinct points)

- **Model sync as absolute audio-ms per bar** (`barTimeMs[barIndex]`), not a relative signed offset. Emit `syncTime = barTimeMs[bar]` directly; alphaTab already carries `syncTime` + `synthTick`, so
  sign bugs become impossible.
- **Anchor on the first _downbeat_, not the first note.** First notes are often pickups/ghost notes/transcription errors. If the tab has an anacrusis, anchor the first full downbeat and let the pickup
  precede it.
- **Detect the intro/lead-in explicitly**: `leadInMs = time of first strong
  downbeat matching the tab's opening pattern`; `barTimeMs[0] = leadInMs`.
- **Advanced = sparse monotone piecewise-linear anchors (3–6), not free per-8-bar drift.** This mirrors alphaTab's `syncBpm` concept; free drift is fragile.
- **Delete the −2000 ms clamp and the "negative offset" concept entirely.**
- **Ground truth = alphaTab Media-Sync Editor** (same format we emit), so the labeling tool and the target format are identical.
- **Don't write bespoke DSP:** librosa onset+chroma, Beat This! downbeats, partitura unfold, parangonar/Sync-Toolbox DTW.

### 7.4 Consensus proposed design (what to build)

**Preprocessing (once per song):**

1. **Unfold the tab** (repeats / endings / D.S. / coda) → a linear list of `(barIndex, occurrence, synthMs)`. Keep the alphaTab MIDI events as the reference (velocity + channel).
2. **Detect intro & bar phase** in the audio: Beat This! downbeats (fallback: tab-tempo + `librosa.beat` + kick-band phase search).
3. **Feature choice:** drums stem → **multi-band onset envelopes** (kick/snare/hats); no stem → **chroma/pitch** (Basic Pitch on guitar/bass stems, CENS chroma).

**SIMPLE (one anchor):**

- Candidate offsets = **audio downbeats within a bounded intro window** (e.g. ≤ 20 s), each scored by multi-band, normalized, velocity-weighted matching, with a **prior peaked at 0**.
- Pick argmax → refine ±50 ms → **assert `offset ≥ 0`**.
- Emit bar 0; every later bar is `tab_bar_start + offset` (monotonic by construction).
- Confidence = **peak-to-sidelobe** (bar-ambiguity), not z-vs-random.

**ADVANCED (anchor + gentle drift):**

- Global stage as SIMPLE, with tempo-octave sanity check.
- **Subsequence DTW** on beat-synchronous chroma (score-chroma from the alphaTab MIDI vs. audio chroma; `librosa.sequence.dtw(subseq=True)` or Sync Toolbox). Subsequence DTW natively skips audio
  intros absent from the tab.
- Sample the warping path at each bar → per-bar times → **isotonic regression** (monotonic) → clamp min bar duration → `barTimeMs[0] = max(·, 0)`.
- Emit a point at each bar (or at anchors + tempo changes).
- Optional micro-snap to nearest appropriate-band onset within ±30 ms.

**AUTO:** keep the held-out test but add **hard gates**: reject candidates that are non-monotonic, imply `offset < 0`, imply content before 0, or whose tempo ratio is off by ≥ 3%; downgrade confidence
instead of emitting a confident-wrong sync.

**UX escape hatch:** let the user place **2–5 anchors** and auto-fill between them (GoPlayAlong/alphaTab pattern). This also generates ground truth.

### 7.5 Known unknowns / open questions

- Whether Beat This! / Basic Pitch are acceptable as new (optional) Python deps on a CPU-only Windows box; both can be cached per audio hash.
- Whether to stay lib-only (librosa `subseq` DTW, no new deps) or adopt Sync Toolbox / parangonar wholesale.
- How to represent unfolded repeats in the existing `\sync` output without breaking It's MyTabs playback (occurrence support exists but is untested here).
- Whether the tab's omitted-intro case should shift bar 0 to a **negative internal synth time** (pickup) or clamp to the first full downbeat.

---

## 8. Evaluation / validation plan

### 8.1 Ground truth

1. **Synthetic corpus (primary, deterministic):** render GP tabs to audio at a known tempo; inject perturbations — silent intro of N s, ±3% stretch, dense mix, mp3 re-encode, repeats. Encode each bug
   class as a unit test; make it the CI gate. _(We already have a real-song corpus in `data/tabs/`.)_
2. **Hand-labelled anchors on real songs (~30–60):** annotate bar-boundary audio times (bar 0 especially) using the **alphaTab Media-Sync Editor** (same format we emit).
3. **Public rhythm sets** (Beat This! annotations, Ballroom/GTZAN/SMC/Harmonix/ ASAP) to validate only the front-end downbeats.

### 8.2 Metrics (the ones that catch the reported bug)

| Metric                      | Definition                                                                                              | Why                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Bar-0 start error**       | signed `predicted − true` offset(bar 0); median + % with `abs(err) > 100 ms`, broken down by intro type | _the reported bug_                |
| **Bar-start accuracy**      | per-anchor `abs(pred − true)`; median, % within 20/50/100 ms                                            | overall quality                   |
| **Off-by-N-bar rate**       | errors clustered `mod bar_length`                                                                       | exposes aliasing                  |
| **Post-repeat error**       | error immediately after a repeat and at the last bar                                                    | catches occurrence/structure bugs |
| **Monotonicity violations** | count of `t_b ≤ t_{b−1}`                                                                                | must be 0                         |
| **Range violations**        | count of `barTimeMs < 0` / out-of-audio                                                                 | must be 0                         |
| **Continuity / F-measure**  | `mir_eval.beat.continuity` / `.f_measure` (±70 ms)                                                      | standard, comparable              |
| **Tempo-octave**            | implied/annotated ratio near 0.5/2                                                                      | metadata errors                   |
| **AUTO regret**             | did AUTO pick the better mode vs. ground truth?                                                         | meta-quality                      |
| **Confidence calibration**  | reliability curve (bucket vs. observed error)                                                           | catches "confident-wrong"         |

### 8.3 Process

- **Freeze corpus + metric script; gate changes** on no regression and on improvements to **bar-0 error** and **off-by-N rate**.
- **Automatic error taxonomy** per failing song: {off-by-N, intro-miss, negative-offset, repeat-miss, tempo-octave, no-metric}.
- **Ablations:** drums-stem on/off; simple vs advanced; downbeat anchor on/off; structure expansion on/off; chroma fallback on/off.
- **Debug overlay:** waveform + onset envelopes + predicted bar markers to an image per run (extend `validate.py`).
- **Human A/B:** click-track overlay rated by ear.

---

## 9. Appendix

### 9.1 Reproduce the current engine locally

```bat
:: from the repo root
deno task setup          :: install + build the frontend
deno task setup-sync     :: create sync/worker/.venv + install librosa/scipy/etc.
deno task start          :: run at http://localhost:47777
```

Run the worker by hand (needs a timeline JSON produced by alphaTab):

```powershell
sync\worker\.venv\Scripts\python.exe sync\worker\analyze.py <timeline.json> <audio> [drums.ogg|-] [auto|simple|advanced]
```

### 9.2 Environment notes discovered during review

- `yt-dlp` / `spotdl` / `python` live in `%LOCALAPPDATA%\Programs\Python\...\Scripts` and `ffmpeg` may be bundled elsewhere; `backend/tools.ts` resolves these and honors `YTDLP_PATH` / `SPOTDL_PATH` /
  `PYTHON_PATH` / `FFMPEG_PATH`.
- The Windows Store `python` stub shadows a real interpreter; `tools.ts` skips it.
- The Demucs drums stem is expected at `data/tabs/<id>/<audioBase>_drums.ogg`.

### 9.3 Glossary

- **Bar / master bar** — a measure in the tab; sync points are per master bar.
- **Downbeat** — the first beat of a bar (the bar phase).
- **Onset** — the perceptual start of a note/drum hit.
- **Offset** — where tab time 0 lands in the audio (ms).
- **Drift** — per-bar deviation from the global offset/scale line.
- **Occurrence** — which repeat pass a sync point applies to in alphaTab.
- **DTW** — dynamic time warping; subsequence DTW allows an unmatched prefix.
- **HPSS** — harmonic/percussive source separation.

---

_Prepared from a review of the current code (`analyze.py`, `auto-sync.ts`, `timeline.ts`, `export-gp.ts`, `Tab.vue`, `validate.py`), online research (beat_this, synctoolbox, libfmp, parangonar,
partitura, Basic Pitch, Demucs, GoPlayAlong, Guitar Pro, alphaTab, Soundslice, Rocksmith, etc.), and two independent LLM reviews. Licenses were checked where noted but should be re-verified before
adoption._

---

# Part II — Songsterr reference timing (the ground truth we were missing)

> Added after analysing [`teaqu/guitar-pro-youtube-sync`](https://github.com/teaqu/guitar-pro-youtube-sync). **This supersedes the "improve the DSP engine" framing in Part I**: the best alignment data
> already exists, published by Songsterr, and costs no DSP at all.

## 10. The finding

Songsterr exposes two undocumented-but-public JSON endpoints:

| Endpoint                                           | Returns                                                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/meta/{songId}`                           | title, artist, `revisionId`, tracks (with tunings), and the list of synced videos                                                     |
| `GET /api/video-points/{songId}/{revisionId}/list` | for each synced video: `videoId`, `feature` (null/backing/solo/…), and **`points`: one timestamp in seconds per _performed measure_** |

`points[i]` is **where measure `i` begins in that specific YouTube video**.

### 10.1 Why this matters

This is _exactly the data the Songsterr player uses_ to keep a tab in step with a recording. If we sync against one of those videos, alignment is **exact by construction** — zero signal processing,
zero drift, zero aliasing.

### 10.2 Evidence (measured 2026-10-16)

| Song (Songsterr id)                                | Tab bars                        | Songsterr `points`  | Notes                                         |
| -------------------------------------------------- | ------------------------------- | ------------------- | --------------------------------------------- |
| Black Veil Brides – Fallen Angels (81487)          | 161                             | 161                 | point spacing 1.381 s ≡ 174 BPM (tab BPM 174) |
| BVB – Perfect Weapon (62091)                       | 188                             | 188                 | `points[0] = 46.23 s` (video intro)           |
| BVB – Rebel Love Song (83253)                      | 187                             | 187                 | spacing 1.233 s ≡ 196 BPM                     |
| Metallica – Master of Puppets (455118)             | 418                             | 414–419 (per video) | tempo varies 0.37–2.36 s/bar                  |
| Falling in Reverse – The Drug In Me Is You (83604) | 128                             | 129                 | `points[0] = 7.91 s`                          |
| Black Veil Brides – Faithless (393327)             | 101                             | 101                 | spacing 2.902 s ≡ 83 BPM                      |
| BMTH – Pray for Plagues 2026 (5977728)             | 162 notated / **186 performed** | 185 (best entry)    | repeats: points follow the _performed_ order  |

Conclusions:

1. `points` align with the tab **measure for measure** (no repeats → count equal).
2. With repeats, the points follow the **repeat-unfolded (performed) order** — `186` performed bars matched the `185`-point entry, while `162`-point entries came from other revisions.
3. `points[0]` captures the video's **lead-in** (e.g. 46.23 s), which Part I's engine had no principled way to find.

### 10.3 The current engine, measured against ground truth

Comparing the existing DSP `advancedSync` for Fallen Angels against Songsterr's points for the same song:

- per-bar duration difference: **median 0 ms, mean |diff| 27.9 ms, max 221 ms**.

So the DSP engine finds the right _shape_ but adds tens of milliseconds of per-bar jitter — audible in fast passages and enough to make tab/audio feel "loose". Songsterr's points are exact.

## 11. What was implemented ("Songsterr reference sync")

One-click exact alignment, additive and non-destructive (the existing search/auto-sync flow is untouched):

- `backend/songsterr/video-points.ts` — meta + video-points clients, `parseSongsterrSongId`, `songIdFromOriginalFilename`, `buildExactSync`, `listSongsterrSources`, `exactSyncForVideo`.
- `backend/songsterr/reference-sync.ts` — `resolveSongsterrRef` (uses the stored ref, else recovers `songId` from the imported filename and backfills), `listSourcesForTab`, `applyExactSync` (download
  the video's audio → write `advancedSync` directly from the points).
- `backend/songsterr/timeline.ts` — new `performedBars` (repeat-unfolded bar order + `occurrence`, from `MidiFileGenerator.tickLookup`), so points map onto the correct `\sync <bar> <occurrence> <ms>`
  targets even with repeats.
- `backend/zod.ts` / `backend/tab.ts` / `backend/songsterr/import-tab.ts` — persist `songsterr: { songId, revisionId, url }` on import.
- `backend/main.ts` — `GET /api/tab/:id/songsterr-sources` and `POST /api/tab/:id/songsterr-sources`.
- `frontend/src/pages/TabConfig.vue` — "Songsterr exact sync (recommended)" panel: pick a source → download + lock. Sources whose measure count matches the tab are badged **exact**.

Verified end-to-end on tab 10 (Fallen Angels): POST downloaded the Songsterr default video and wrote a 161-bar exact sync (`\sync 0 0 700 … \sync 160 0 221690`), monotonic and spanning the recording;
UI renders with no console errors.

### 11.1 Caveats / guards

- **Revision mismatch** → point count no longer lines up with the tab; the API returns that as an error and the UI tells the user to pick another source or use Auto-sync. Sources are sorted
  best-match-first.
- **YouTube availability / region locks** → the download step surfaces the usual yt-dlp error.
- **Repeats** → mapped via `performedBars`; ±1 tolerance accommodates a trailing entry.

## 12. Next: Songsterr timing as a prior for _any_ audio (Part III)

The same data helps even when the user brings their own recording (Spotify, a different upload): take Songsterr's **exact per-bar profile**, and solve for a **single global offset** instead of
searching tempo + drift blindly. That makes "simple sync = one offset" genuinely correct and removes the per-bar jitter measured in §10.3.

Sketch:

1. `auto-sync.ts`: when `resolveSongsterrRef` succeeds, fetch the best-matching video's `points` and pass them (plus `performedBars`) to `analyze.py`.
2. `analyze.py`: map the reference onsets through the Songsterr profile (`t → profile[bar] + frac·(profile[bar+1]−profile[bar])`), then search only `offset` (and a ±0.5% scale). Candidate offsets
   seeded by the first detected onsets + the existing DSP result; pick by held-out hit rate.
3. Fall back to the Part I engine when no points exist, and choose between the two by held-out hit rate so it can never regress.
