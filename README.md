<div align="center" width="100%">
    <img src="./frontend/public/icon.png" width="128" alt="TabSync" />
</div>

# TabSync

A self-hosted guitar/bass tab player and practice tool that **syncs tabs to real recordings**. Give it a Songsterr link and it fetches the tab, finds the audio (Spotify or YouTube), works out the timing, and locks them together — playable in the browser, or exported as a single Guitar Pro file.

TabSync is a fork of **[It's MyTabs](https://github.com/louislam/its-mytabs)** by **[louislam](https://github.com/louislam)**, extended with an automatic tab↔audio sync engine, a Songsterr importer, audio acquisition, and a Guitar Pro exporter.

> **Credits first:** the tab rendering (alphaTab), the player, the MIDI synth, the source separation, and the entire web UI are **louislam's work** from *It's MyTabs* (MIT). TabSync builds the tab-acquisition, audio-acquisition, sync-engine, export, and practice layers on top of it. See [Credits](#credits).

---

## Why

Tabs from Songsterr don't line up with the audio: the tab's BPM is rounded, so the recording drifts out of sync "bar by bar" — and fixing that by hand in Guitar Pro (dragging an audio track, eyeballing drum spikes) is tedious. TabSync automates the whole loop.

## What TabSync adds (on top of It's MyTabs)

- **Import from Songsterr** — paste a Songsterr URL; it fetches the per-track revision data and converts it to a tab (multi-track, drums, tempo map, sections, tunings).
- **Audio search + download, split by source** — search **Spotify** and **YouTube** side by side and download whichever you pick.
- **Automatic sync engine** — with two explicit actions:
  - **Simple Sync** — a single offset (best for the majority of tabs, whose tempo is correct).
  - **Advanced Sync** — tempo-scale correction + bounded per-bar drift correction (for tabs whose BPM is rounded/off).
  - Each result is **self-scored** against the audio's drum onsets and reported as a confidence (`good`/`fair`/`poor`).
- **Guitar Pro export** — download a single `.gp` with the audio embedded as a backing track and the sync points baked in; opens in Guitar Pro 8.
- **Practice mode** — slow the audio + tab down together, loop a highlighted section with a count-in on each loop, and a **progressive speed builder** (e.g. start 50%, +5% every loop, up to a max).
- **Validation harness** — a per-bar residual report + waveform overlay image to see exactly how well a sync locks.

## What it inherits from It's MyTabs

Everything below is louislam's original work, kept intact:

- Renders and plays **.gp, .gpx, .gp3–.gp5, .musicxml, .capx** tabs (via alphaTab)
- **MIDI synth** playback with per-track **mute / solo / volume**
- Upload and play **audio files** and **YouTube** videos
- **Demucs source separation** (bass / drums / guitar) + stem muting
- Cursor modes (follow / auto-scroll / bar highlight / off), note coloring, dark/light themes
- Share tabs with a public link, favorites, recent tabs
- Mobile-friendly UI

## Requirements

| Purpose | Needs |
|---|---|
| App (always) | **[Deno](https://deno.land/) 2.4+** |
| Songsterr import | Deno only (outbound access to songsterr.com + its CDN) |
| YouTube audio | **`yt-dlp`** + **`ffmpeg`** |
| Spotify audio | **`spotdl`** (`pip install spotdl`) + `python` on PATH |
| Auto-sync engine | **Python 3.10+** with the worker's deps — `librosa`, `numpy`, `scipy`, `soundfile`, `matplotlib` (see `sync/worker/`) |
| Stem separation (optional) | Demucs ONNX model (downloaded on demand) |

## Quick start (Windows)

```bat
:: from the repo root
start.bat
```

`start.bat` builds the frontend on first run (`deno task setup`) and launches the app at **http://localhost:47777**.

### Manual

```bash
# install deps + build the frontend
deno task setup

# run
deno task start
```

Then open http://localhost:47777.

## How to use (the loop)

1. **Import a tab** — on the Home page, paste a **Songsterr URL** → *Import from Songsterr*.
2. **Get the audio** — open the tab → *Youtube & Audio files* → the search box (pre-filled with artist + title) → pick a **Spotify** or **YouTube** result → *Download*. Auto-sync runs automatically afterwards.
3. **Sync it** — run **Simple Sync** first (most songs); if it drifts, use **Advanced Sync**. The toast tells you the confidence.
4. **Play it** — back on the tab, select the audio and press play. Use *Practice* for slowed/looped/progressive-speed practice.
5. **(Optional) Guitar Pro** — click **Export .gp** in the audio view, then open it in Guitar Pro 8.

## Where files live

Everything is stored under `data/` (git-ignored):

```
data/
├─ tabs/<id>/            one folder per song (id = the number in /tab/<id>)
│  ├─ tab.gp             the tab
│  ├─ <name>.mp3         the audio (and separated stems *.{bass,guitar,drums}.ogg)
│  └─ config.json        title, artist, audio list + sync points
├─ config.db             app database (users/sessions)
└─ config.json           app auth secret
```

## How the sync engine works

`sync/worker/analyze.py` (Python + librosa) aligns a tab's timeline to the audio:

1. **Simple** — assume the tab tempo is correct (scale = 1.0); find the single offset that puts the most of the tab's **drum hits onto the audio's onset peaks** (computed as an FFT correlation profile, so it optimises that objective directly).
2. **Advanced** — search the tempo scale near 1.0 and add a bounded, cumulative per-bar drift correction (so it can follow tempo rounding without jumping a beat).
3. **Confidence** — each result is scored (hit-rate z-score vs. a random-offset baseline) and returned as `good`/`fair`/`poor`.

Design notes:
- librosa's BPM estimate is *not* trusted for the scale (it octave-errors); the search is anchored at 1.0.
- Drift correction is bounded to ±½ beat per window.

## Project layout

```
backend/            Deno/Hono server
  songsterr/        Songsterr → alphaTab → .gp importer (ported from songsterr-downloader)
  audio-import.ts   YouTube (yt-dlp) + Spotify (spotdl) search/download
  sync/auto-sync.ts orchestrates the Python sync worker
  export-gp.ts      unified .gp export (audio + sync points)
sync/worker/        Python: analyze.py (sync engine), validate.py (harness), spotify_search.py
frontend/           Vue 3 + alphaTab UI (It's MyTabs)
```

## Credits

- **[It's MyTabs](https://github.com/louislam/its-mytabs)** by **louislam** — the original project this forks (MIT). The app, player, UI, synth, and separation are his.
- **[alphaTab](https://github.com/CoderLine/alphaTab)** by Daniel Kuschny — tab rendering/parsing; also the `.gp` writer and backing-track/sync-point model used by the export.
- **[songsterr-downloader](https://github.com/Metaphysics0/songsterr-downloader)** by Metaphysics0 — the Songsterr → alphaTab conversion the importer is ported from (MIT).
- **[spotdl](https://github.com/spotdl/spotify-downloader)**, **[yt-dlp](https://github.com/yt-dlp/yt-dlp)**, **[ffmpeg](https://ffmpeg.org/)**, **[librosa](https://librosa.org/)**, and **[Demucs / HTDemucs](https://github.com/facebookresearch/demucs)** power the audio side.

## License

This project inherits the **MIT License** from *It's MyTabs*. See [LICENSE](./LICENSE).
