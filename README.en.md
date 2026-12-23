# DSH BootScreen

[中文](README.md)

A startup transition layer for DSH (DeepSeek Harness). Not a boot ad: strictly time-boxed, aware of DSH readiness, disappears automatically on any error, and never blocks DSH startup.

![Boot layer illustration](docs/images/01-boot-layer.svg)
![Ready fade-out illustration](docs/images/02-ready-fade.svg)
![Canopy entry in official Settings illustration](docs/images/03-settings-entry.svg)
![Asset management and preview illustration](docs/images/04-assets-preview.svg)
![Desktop icon pack and safe mode illustration](docs/images/05-icon-and-safe.svg)
![Element editor, nine-grid position and sliders illustration](docs/images/06-element-editor.svg)
![Multi-scene loop and crossfade illustration](docs/images/07-multi-scene.svg)

> All images above are illustrations (labeled in-image); real-device screenshots will replace them.

## Core principles (P0)

1. **Readiness first**: a DOM key-node signal (strong) or consecutive local-route probes (medium) trigger fade-out; fixed duration is only a fallback.
2. **Hard timeout & circuit-break**: a hard display limit forces exit; asset/config/render/probe errors break the whole layer or degrade it, logging only sanitized entries, never a blocking dialog.
3. **Silent by default**: first run, default config, and after reset — volume 0, video sound and background music off; sound only when explicitly enabled with volume > 0 (audio AND-gate).
4. **Never blocks the host**: host/client `apply` return synchronously; IO, retries, and probes are all async.
5. **Local-first, offline, no ads**: built-in static visual + text by default, no login, no telemetry; network playlist is optional (empty by default, https-only, ignored entirely in safe mode, LRU cache capped at 200MB by default).
6. **Skippable**: click or Esc fades out and destroys immediately (250–400ms).
7. **Safety switches win**: see below.

## Coverage window (honest limits)

The client mounts only once the host page `document.body` exists, so BootScreen covers "client executed → DSH UI ready". The blank period before the host's first paint cannot be covered. If the UI is already ready when the plugin runs, the layer is not shown at all. Minimum display 600ms prevents flicker (user skip is exempt). Since v0.3.0 a usable local snapshot shows immediately without waiting for the host config; a host disable/safe decision arriving afterwards removes the layer at once. A normal disable is already in the snapshot and never flashes; only the first launch after externally changing the env/config may flash briefly (<250ms) before removal.

## Install

```bash
dsh plugin --profile web add dsh-bootscreen@github:Mougic/dsh-bootscreen#v0.4.0
```

### Updating (no uninstall, never use the bare URL)

When installing/updating by pasting an address in the DSH plugin page, the address **must carry a version tag** — just change the version number each time:

```
https://github.com/Mougic/dsh-bootscreen.git#v0.4.0
```

Reinstalling with the bare URL `https://github.com/Mougic/dsh-bootscreen.git` leaves the dependency spec identical to the installed one, so the installer cannot tell which package was installed and fails. The plugin is not broken and you do **not** need to uninstall first — install again with the new version tag. The CLI form works the same way (adjust `--profile` to your actual profile, e.g. `desktop`); fully restart DSH afterwards. Settings → About has a one-click copy of the tagged update URL.

## Usage

- Shows automatically at startup, fades out when DSH is ready; click or Esc to skip.
- **Settings entry**: the "天幕 / Canopy" item in DSH's official Settings dialog (bottom-left) plus `Alt+Shift+B` are the main entry; the **floating entry button is hidden by default** and can be enabled in Settings → General (draggable). Migration: the v1 defaults (auto / show entry) become off, an explicit always-show is kept; if injection fails use the shortcut or enable the floating entry.
- **Settings panel**: first row shows the plugin name, a version badge and a status dot; the **live preview canvas stays sticky at the top** on both module and detail pages and is directly draggable, with a scene bar above it (add/duplicate/delete/reorder/rename scenes) and a full-screen preview button. Below, eight first-level modules with icons (Scenes & Elements / Playback & Animation / Assets / Sound / General / Icon / Data / Guide & About) drill into detail pages with consistent back navigation; search works across modules. Every numeric setting is a slider with a value+unit on the right; tap the value to type an exact number. Preview and boot layer share one renderer (WYSIWYG).
- **Multi-scene screens (schema v3)**: each scene has its own elements, duration and enter/exit animation; play in order looping, first scene only, or stop on the last, with crossfades between scenes. Limits: 10 scenes, 100 elements total. v2 single-canvas and v1 configs migrate to one scene automatically; import v1/v2/v3, export is always v3. Enter presets (none/fade/slide-up/zoom/blur reveal) and exit presets (none/fade/slide-down/zoom) with 0-1000ms duration sliders; ready termination uses the exit animation clamped to 400ms so the hard limit is never delayed, and reduced-motion falls back to fade.
- **Element editor**: text / image / animated / video / audio composed on one screen; drag to move, corner-drag to resize, top-dot drag to rotate, adjust opacity, delete/duplicate/reorder layers. Text color/size/alignment, a nine-grid position picker plus free dragging, double-click to edit content. Media elements are either sequence (one at a time, legacy playlist semantics) or always-on (composed).
- **Audio/video trim (conservative)**: set start/end seconds per video/audio element; playback seeks to the start and stops/advances/loops at the end, **source files untouched**; precision is keyframe-limited, not frame-exact. Sound elements default off at volume 0 behind the same audio gate — silent by default stands.
- **First frame is your content**: the element composition (text/image/audio/video/animated) renders synchronously from the snapshot layout on the very first frame, without waiting for the host config. Config schema is now v3 (multi-scene); old configs migrate automatically, v1/v2 JSON imports still work, exports are v3. Oversized snapshots degrade to the first scene. v0.4 enables the `immediately:true` real-device trial (earlier injection; diagnostics record client-run to layer-visible milliseconds; if the host misbehaves, set `dsh.client.immediately` back to false in package.json and reinstall with a tagged URL to roll back). The layer fills the web content area in a matching tone and does not cover native window buttons (they live outside web content; covering them would trap the user).
- **Guide / feedback / about**: built-in guide (quick start, shortcuts, update without uninstalling, safety switches, FAQ; zh/en, offline), feedback via GitHub Issues (opens only on your click) plus copy-diagnostics and a suggestion template; About shows version, license, repository and update guidance. Full-screen preview collapses the sheet and restores it afterwards; sequence items and scenes crossfade (off under reduced-motion).
- **Desktop icon**: the Icon group lets you upload your own image as the icon (auto center-cropped, multi-size) or use the built-in canopy icon; download a single .ico or the icon pack (.ico/.icns/PNG set/SVG as zip) and follow the in-page 3 steps to change a Windows shortcut icon manually (browsers cannot modify desktop shortcuts directly); optional one-click + restore scripts (file picker, auto-backup; antivirus may block — risks stated in settings); favicon sync off by default. The plugin never silently modifies your desktop.
- Config: `~/.dsh/bootscreen.json` (0600); assets: `~/.dsh/bootscreen-assets/` (0700, random names, type sniffing, video ≤100MB / animated image ≤50MB / still image·audio ≤20MB, Range streaming; uploads and network downloads stream to disk, never whole-file in memory); network cache: `~/.dsh/bootscreen-cache/` (index stores only URL hashes + hostnames); log: `~/.dsh/bootscreen.log.jsonl` (sanitized, rotated).
- Corrupt config skips display but keeps the settings entry, so you can reset from the settings page.

## Safety switches

Priority: command line > environment > user config.

| Switch | Effect | Status |
|---|---|---|
| `DSH_BOOTSCREEN=0` (or `false`/`off`) | Fully disabled | ✅ |
| `DSH_BOOTSCREEN=safe` | Safe mode: no network assets, no audio, no asset/cache writes | ✅ |
| `DSH_BOOTSCREEN=1` | Explicitly enabled (overrides config disable) | ✅ |
| `--dsh-disable-bootscreen` / `--dsh-bootscreen-safe` | Same as above | ⏳ P2: not enabled until DSH CLI tolerance of unknown flags is verified on a real device; parsing is implemented and unit-tested |

Repeated circuit-breaks (≥2 of the last 3 launches; backgrounding does not count) auto-enter safe mode next launch.

## Roadmap

- **v0.1.0** P0 lifeline.
- **v0.1.1** (shipped inside v0.2.0) nine real-device prevention fixes.
- **v0.2.1** (same content as v0.2.0, version aligned to the release tag) official-Settings entry with fallback, canopy icon, desktop icon pack, full settings, text layout, asset management, network playlist + cache, BGM, diagnostics, zh/en, README images.
- **v0.3.0**: element model (schema v2) + live preview canvas (drag/resize/rotate/recolor/double-click text, shared preview/boot renderer, snapshot first frame), category drill-in settings, floating entry off by default (official item + shortcut primary), audio/video start-end trim (seek at playback, source untouched); animated uploads, button toast feedback, no boot-layer icon, custom desktop icon; full optimization pass — snapshot-first display, 64KB-bounded sniffing, upload precheck + streaming to disk, streaming network cache, lazy thumbnails, 7 text positions, cache-touch throttling, media fit, drag/paste upload, text variables, crossfade, progress line.
- **v0.4.0 (this release)**: panel rebuild (name+version badge+status dot, sticky preview, eight icon modules, full-screen preview), multi-scene model (schema v3, scene bar, loop/single/once, crossfade, limits, snapshot degradation), sliders everywhere with values (tap for exact entry), scene enter/exit animation presets (ready exit clamped to 400ms), nine-grid text position, guide/feedback/about, content-area tone blending, immediately trial with first-frame measurement.
- **v0.5.0 (planned)**: Win+B/Alt+B loop playback with hint element, automatic version check (detection + tagged update guidance only, no silent hot update), audio waveform, element-level animation, real-device screenshots replacing illustrations. CLI flags and host readiness event still await real-device verification.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build     # emits lib/ (committed; git installs need no build)
npm run verify
```

Layout: `src/core` pure logic, `src/host` Node half (loopback-guarded local routes + storage), `src/client` browser half (Shadow DOM overlay / settings / Settings injection). Invariants: `docs/invariants.md`.

## License

MIT
