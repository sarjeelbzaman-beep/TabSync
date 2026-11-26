# TabSync on Android — options & scope

> Status: **ideas only.** Nothing here is built yet. This document compares the
> realistic ways to get TabSync onto an Android phone, ordered from "easiest
> lift" to "most work".

## The shape of the problem

TabSync is not a static site. It is:

- a **Vue 3 + alphaTab** frontend (renders tabs, plays audio, sync editor),
- a **Deno backend** (HTTP API, SQLite + Deno KV, file storage, Socket.IO),
- optional **Python helpers** (auto-sync DSP, Spotify search) and external tools
  (`yt-dlp`, `ffmpeg`).

That backend is the constraint: there is no practical way to run the Deno server
*inside* a normal Android app. So every option below is really a choice between:

1. **Phone talks to the PC** (PC must be on) — easiest by far.
2. **Phone runs the whole server** (Termux) — no PC, but fragile.
3. **Rewrite the backend** for mobile — biggest lift, out of scope.

---

## TL;DR recommendation

| # | Option | Effort | Needs PC on? | Feels like an app? |
|---|--------|--------|--------------|--------------------|
| 0 | Browser over LAN | ~0 | Yes | No |
| 1 | **PWA (installable web app)** | **~half a day** | Yes | Yes (icon, no browser chrome) |
| 2 | Capacitor APK wrapper | 1–2 days | Yes | Yes (real APK) |
| 3 | Termux (server on phone) | 1 day experiment | **No** | Meh |
| 4 | Tauri 2 Mobile | 3–5 days | Yes | Yes |

**Recommended path:** do **Option 1 (PWA)** first. It is the best
effort-to-payoff ratio, needs no Android toolchain, and you can always wrap the
same frontend in Capacitor later if you want a real APK.

---

## Option 0 — Just open it in the phone browser (do this today)

1. Find the PC's LAN IP: `ipconfig` → e.g. `192.168.1.50`.
2. Allow inbound TCP **47777** through Windows Firewall (Private network).
3. On the phone: `http://192.168.1.50:47777`.

Zero code changes. Useful immediately for checking how the UI behaves on a
phone, and it tells you how much mobile-specific UI work is actually needed.

**Caveats:** PC must be awake; same Wi-Fi; no offline; the desktop layout will
feel cramped in portrait.

---

## Option 1 — PWA (installable web app) ⭐ recommended

Turn the existing site into a Progressive Web App. Android Chrome then offers
**"Install app"**, and it launches in its own window with an icon on the home
screen — visually indistinguishable from a native app for most purposes.

### What it needs

- `manifest.webmanifest` (name, icons, `display: standalone`, theme color).
- A service worker to cache the app shell (`vite-plugin-pwa` does this).
- **A secure context.** This is the one real gotcha:
  - `https://…` ✅
  - `http://localhost` ✅ (also via `adb reverse`)
  - `http://192.168.x.x` ❌ — service workers and install prompts are disabled.

### Ways to get a secure context without buying a domain

| Method | How | Trade-off |
|--------|-----|-----------|
| **`adb reverse`** | USB cable, `adb reverse tcp:47777 tcp:47777`, open `http://localhost:47777` | Only while plugged in; needs USB debugging |
| **Tailscale Serve** | Install Tailscale on PC + phone, `tailscale serve 47777`, open the `https://*.ts.net` URL | Works anywhere, free, HTTPS cert included; needs Tailscale on both |
| Self-signed cert + install CA | `mkcert`, install the CA on Android | Fiddly, per-device |
| Tunnel (Cloudflare/ngrok) | Public HTTPS URL | Exposes the app; extra dependency |

`adb reverse` is the simplest "just for me, on my desk" answer.
Tailscale is the simplest "works anywhere" answer.

### Code changes

- Add `vite-plugin-pwa` and a manifest + icons (reuse `frontend/public/icon.png`).
- `registerType: "autoUpdate"`; precache `dist/` (≈11.5 MB — fine).
- Do **not** precache `data/` (audio/tabs); treat it as network-only.
- Make sure API calls are relative (`/api/...`) — they already are.
- Add `navigator.wakeLock` while playing so the screen does not sleep.
- Add a mobile CSS pass (see "The real work" below).

### Pros / cons

- ✅ No Android SDK, no APK signing, no Play Store.
- ✅ One codebase; updates are instant.
- ✅ Can be "installed" on any phone/tablet/desktop.
- ❌ Still needs the PC running.
- ❌ No true offline library.
- ❌ Installability depends on the secure-context workaround.

---

## Option 2 — Capacitor APK wrapper

Wrap the built frontend in a native Android shell. Produces a real `.apk` you
sideload (no Play Store needed).

### Two flavours

**2a. Remote-URL shell (easiest, ~1 day)**

```ts
// capacitor.config.ts
server: { url: "http://192.168.1.50:47777", cleartext: true }
```

The APK is essentially a branded WebView pointed at the PC. You get an icon,
splash screen, no address bar, and the Android back button. But it is still
useless when the PC is off, and a hard-coded IP is brittle.

**2b. Bundled frontend + remote API (more work, ~2 days)**

Ship `dist/` inside the APK (`webDir: "dist"`), and point API/audio URLs at the
PC. Faster startup and the UI works offline-ish, but you must handle:

- CORS on the backend (currently only enabled in dev).
- Absolute URLs for `/api/*`, audio files, and the Socket.IO connection.
- A settings screen for the server address (so the IP is not hard-coded).

### Why Capacitor over Tauri/Electron

- Capacitor reuses the existing web build verbatim.
- Android Studio is only needed for the final build; `gradle assembleDebug`
  works headlessly.
- Tauri 2 Mobile is leaner but adds a Rust toolchain and gives no advantage
  here, since the Deno backend cannot run on the phone anyway.

### Pros / cons

- ✅ Real installable APK, app icon, splash, native file picker for `.gp` import.
- ✅ Can request a wake lock, share intents, etc.
- ❌ Android toolchain (JDK + Android SDK), signing, per-device sideload.
- ❌ Still PC-dependent.

---

## Option 3 — Run everything on the phone (Termux)

Install [Termux](https://f-droid.org/packages/com.termux/) (from F-Droid, not the
Play Store version), then:

```bash
pkg install deno python ffmpeg git
git clone <repo> && cd TabSync
deno task build-frontend
deno task start          # http://localhost:47777
```

Open `http://localhost:47777` in Chrome on the phone.

### Reality check

| Piece | Works? |
|-------|--------|
| Deno + HTTP server | ✅ (Termux's repos have Deno for aarch64; or use `proot-distro` Debian) |
| SQLite + Deno KV | ✅ (bundled, file-based) |
| Frontend + alphaTab + Web Audio | ✅ |
| `yt-dlp` / `ffmpeg` import | ✅ (`pkg install`) |
| Python auto-sync DSP (librosa/scipy) | ⚠️ possible but heavy; may need `proot-distro` Debian |
| ONNX stem separation | ❌ no Android build of the runtime |
| Background reliability | ❌ Android kills Termux unless you `termux-wake-lock` |

### Pros / cons

- ✅ **Fully offline**, no PC, data lives on the phone.
- ✅ Surprisingly little code change (the app is already self-hosted).
- ❌ Fragile: battery optimisation, wake locks, no auto-start, manual updates.
- ❌ Stem separation and possibly auto-sync are unavailable.
- ❌ Not something you could hand to another person.

Best treated as a fun experiment, or as the engine behind a "phone-hosted PWA".

---

## Option 4 — Tauri 2 Mobile (for completeness)

Rust + the system WebView, producing a small APK. Still needs a remote backend,
so it buys you little over Capacitor here. Only worth it if you later rewrite
the backend in Rust or move it to a hosted service.

---

## The real work is the UI, not the packaging

Whichever wrapper you pick, the desktop UI needs a mobile pass. Roughly in
priority order:

1. **Player layout** — alphaTab + transport controls need a portrait layout and
   touch-sized targets. Landscape is the natural orientation for playing.
2. **Sync editor** — dragging sync points is mouse-centric. Hide it on small
   screens, or replace with "tap bar → tap audio position".
3. **Audio autoplay** — mobile browsers block audio until a user gesture; make
   the first tap start playback.
4. **File import** — use the Android document picker instead of `<input type=file>`
   drag-and-drop.
5. **Screen wake lock** — `navigator.wakeLock.request("screen")` while playing.
6. **Data usage** — audio streams at full size; consider a lower-bitrate
   "mobile" transcode for cellular.
7. **Navigation** — hover-only affordances (the tab action buttons) need
   always-visible or long-press equivalents.

---

## Suggested plan

1. **Now:** Option 0 to sanity-check the UI on your phone.
2. **Next (half day):** PWA + `adb reverse` (desk) or Tailscale (anywhere).
3. **If you want a real APK (1–2 days):** Capacitor 2a, then 2b.
4. **Optional:** Termux experiment for a fully offline setup.

## Open questions

- Do you need it to work **away from home** (→ Tailscale) or only on your LAN?
- Is a real `.apk` important, or is a home-screen PWA enough?
- Does it need to work with the **PC off**? (Only Termux gets you there.)
- Is the phone mainly for **playback/practice**, or also for importing and
  syncing new songs?
