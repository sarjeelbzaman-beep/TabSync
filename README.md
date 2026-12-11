<div align="center" width="100%">
    <img src="./frontend/public/icon.png" width="128" alt="TabSync" />
</div>

# TabSync

A self-hosted guitar/bass tab player and practice tool that **syncs tabs to real recordings**. Give it a Songsterr link and it fetches the tab, finds the audio (Spotify or YouTube), works out the
timing, and locks them together — playable in the browser, or exported as a single Guitar Pro file.

TabSync is a fork of **[It's MyTabs](https://github.com/louislam/its-mytabs)** by **[louislam](https://github.com/louislam)**, extended with an automatic tab↔audio sync engine, a Songsterr importer,
audio acquisition, and a Guitar Pro exporter.

> **Credits first:** the tab rendering (alphaTab), the player, the MIDI synth, the source separation, and the entire web UI are **louislam's work** from _It's MyTabs_ (MIT). TabSync builds the
> tab-acquisition, audio-acquisition, sync-engine, export, and practice layers on top of it. See [Credits](#credits).

---

## Screenshots

**Your library** — grouped by tuning, then artist, with tuning filters and a collapsible quick-access panel.

![TabSync home screen](docs/screenshots/home.png)

**The player** — tab, synced audio, loop/count-in practice controls, and per-track tone.

![TabSync player](docs/screenshots/player.png)

## Why

Tabs from Songsterr don't line up with the audio: the tab's BPM is rounded, so the recording drifts out of sync "bar by bar" — and fixing that by hand in Guitar Pro (dragging an audio track,
eyeballing drum spikes) is tedious. TabSync automates the whole loop.

## What TabSync adds (on top of It's MyTabs)

- **Import from Songsterr** — paste a Songsterr URL; it fetches the per-track revision data and converts it to a tab (multi-track, drums, tempo map, sections, tunings).
- **Audio search + download, split by source** — search **Spotify** and **YouTube** side by side and download whichever you pick.
- **Automatic sync engine** — with two explicit actions:
  - **Simple Sync** — a single offset (best for the majority of tabs, whose tempo is correct).
  - **Advanced Sync** — tempo-scale correction + bounded per-bar drift correction (for tabs whose BPM is rounded/off).
  - Each result is **self-scored** against the audio's drum onsets and reported as a confidence (`good`/`fair`/`poor`).
- **Guitar Pro export** — download a single `.gp` with the audio embedded as a backing track and the sync points baked in; opens in Guitar Pro 8.
- **Realistic guitar tone** — drop an `.sf2`/`.sf3` SoundFont into `data/soundfonts/` (git-ignored) and pick it in _Settings → Guitar Tone_. Distorted/overdriven guitar tracks are re-pointed at its
  preset while every other instrument keeps the built-in Sonivox font.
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

| Purpose                    | Needs                                                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App (always)               | **[Deno](https://deno.land/) 2.4+**                                                                                                                                   |
| Songsterr import           | Deno only (outbound access to songsterr.com + its CDN)                                                                                                                |
| YouTube audio              | **`yt-dlp`** + **`ffmpeg`**                                                                                                                                           |
| Spotify audio              | **`spotdl`** (`pip install spotdl`) + `python` on PATH                                                                                                                |
| Auto-sync engine           | **Python 3.10+** with the worker's deps — run `deno task setup-sync` to create `sync/worker/.venv` and install `librosa`, `numpy`, `scipy`, `soundfile`, `matplotlib` |
| Stem separation (optional) | Demucs ONNX model (downloaded on demand)                                                                                                                              |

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

# set up the auto-sync worker's Python venv (one time)
deno task setup-sync

# run
deno task start
```

Then open http://localhost:47777.

> **No login / register:** this build has login disabled. There is a single implicit local user, so the app opens straight to your tabs — no account needed. The `/login` and `/register` routes simply
> redirect home.
>
> **Tool auto-detection:** `yt-dlp`, `ffmpeg`, `python`, and `spotdl` are located automatically even when they are not on `PATH` (per-user Python `Scripts`, winget links, scoop shims, bundled ffmpeg,
> …). Override any of them with the `YTDLP_PATH`, `FFMPEG_PATH`, `PYTHON_PATH`, or `SPOTDL_PATH` environment variables.

### Desktop app (`TabSync.exe`)

Prefer a single double-clickable app? Build the Windows executable:

```bash
deno task build-binary
```

This builds the frontend and compiles everything into **`TabSync.exe`** — one file, no Deno install required. Double-click it: it starts the server, opens your browser, and keeps `data/` next to the
executable. Launching it again while it is already running just re-opens the app instead of starting a second server.

- Data lives in `data/` beside the `.exe` (override with `DATA_DIR`).
- The console window is hidden; a tray icon lets you reopen the app or quit it (right-click → _Quit TabSync_).
- Startup errors are written to `data/tab-sync-error.log` and shown in a dialog.
- Build with `TABSYSYNC_CONSOLE=1` set to keep the console for debugging.
- `start.bat` still works for running from source.

## How to use (the loop)

1. **Import a tab** — on the Home page, paste a **Songsterr URL** → _Import from Songsterr_.
2. **Get the audio** — open the tab → _Youtube & Audio files_ → the search box (pre-filled with artist + title) → pick a **Spotify** or **YouTube** result → _Download_. Auto-sync runs automatically
   afterwards.
3. **Sync it** — run **Simple Sync** first (most songs); if it drifts, use **Advanced Sync**. The toast tells you the confidence.
4. **Play it** — back on the tab, select the audio and press play. Use _Practice_ for slowed/looped/progressive-speed practice.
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

1. **Simple** — assume the tab tempo is correct (scale = 1.0); find the single offset that puts the most of the tab's **drum hits onto the audio's onset peaks**. The offset is found by FFT
   cross-correlation of the peak mask against the tab's onset train (directly optimising the hit rate), then refined to 1 ms.
2. **Advanced** — search the tempo scale near 1.0 and add a bounded, _smoothed_ per-bar drift correction (anchors are estimated independently and median-filtered, so it follows tempo rounding without
   a cumulative runaway).
3. **Choosing** — auto mode picks between the two with a **held-out hit-rate test**: both models are fitted on 3/4 of the onsets and scored on the remaining 1/4, so advanced's extra parameters only
   win if they generalise to unseen onsets. (A higher raw correlation alone is not trusted.)
4. **Confidence** — each result is scored (hit-rate z-score vs. a random-offset baseline) and returned as `good`/`fair`/`poor`.

Design notes:

- Drums are preferred as the reference (de-duplicated so chords/grace notes don't over-weight a beat); note onsets and finally bar starts are the fallbacks.
- Without an isolated drums stem, percussive content is emphasised before onset detection.
- librosa's BPM estimate is _not_ trusted for the scale (it octave-errors); the search is anchored at 1.0.
- Per-bar drift is bounded to ±½ beat (and ≤ 600 ms) per window.
- The engine returns diagnostics (`heldOutHitRate`, `driftRangeMs`, `detectedPeaks`, …) so a sync can be audited.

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
- **[spotdl](https://github.com/spotdl/spotify-downloader)**, **[yt-dlp](https://github.com/yt-dlp/yt-dlp)**, **[ffmpeg](https://ffmpeg.org/)**, **[librosa](https://librosa.org/)**, and
  **[Demucs / HTDemucs](https://github.com/facebookresearch/demucs)** power the audio side.

## License

This project inherits the **MIT License** from _It's MyTabs_. See [LICENSE](./LICENSE).
