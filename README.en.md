# DSH BootScreen

[中文](README.md)

A startup transition layer for DSH (DeepSeek Harness). Not a boot ad: strictly time-boxed, aware of DSH readiness, disappears automatically on any error, and never blocks DSH startup.

![Boot layer illustration](docs/images/01-boot-layer.svg)
![Ready fade-out illustration](docs/images/02-ready-fade.svg)
![Canopy entry in official Settings illustration](docs/images/03-settings-entry.svg)
![Asset management and preview illustration](docs/images/04-assets-preview.svg)
![Desktop icon pack and safe mode illustration](docs/images/05-icon-and-safe.svg)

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

The client mounts only once the host page `document.body` exists, so BootScreen covers "client executed → DSH UI ready". The blank period before the host's first paint cannot be covered. If the UI is already ready when the plugin runs, the layer is not shown at all. Minimum display 600ms prevents flicker (user skip is exempt).

## Install

```bash
dsh plugin --profile web add dsh-bootscreen@github:Mougic/dsh-bootscreen#v0.2.1
```

Use the tagged spec for updates too, then fully restart DSH.

## Usage

- Shows automatically at startup, fades out when DSH is ready; click or Esc to skip.
- **Settings entry**: a "天幕 / Canopy" item injected into the navigation of DSH's official Settings dialog (bottom-left); on injection failure it falls back to a draggable floating button (entry mode: auto / always / never). `Alt+Shift+B` always works.
- **Full settings page** (Apple-style groups, search, zh/en, dark follows system): General / Playback (timing, loop, text layout, video sound, volume, BGM) / Assets (upload image·video·audio, thumbnails, reorder, per-item duration & sound, delete removes host file, network URLs, cache usage & clear, orphan cleanup) / Icon / Data & diagnostics (import/export, reset, sanitized diagnostics copy, log tail) / About. Preview collapses the sheet and restores it afterwards.
- **Desktop icon**: the Icon group downloads a canopy icon pack (.ico/.icns/PNG set/SVG as zip) for manually changing a Windows shortcut icon; optional one-click + restore scripts (file picker, auto-backup; antivirus may block — risks stated in settings); favicon sync off by default. The plugin never silently modifies your desktop.
- Config: `~/.dsh/bootscreen.json` (0600); assets: `~/.dsh/bootscreen-assets/` (0700, random names, type sniffing, video ≤100MB / image·audio ≤20MB, Range streaming); network cache: `~/.dsh/bootscreen-cache/` (index stores only URL hashes + hostnames); log: `~/.dsh/bootscreen.log.jsonl` (sanitized, rotated).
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
- **v0.2.1 (this release; same content as v0.2.0, version aligned to the release tag)** official-Settings entry with fallback, canopy icon, desktop icon pack, full settings, text layout, asset management, network playlist + cache, BGM, diagnostics, zh/en, README images.
- **v0.3.0 P2**: CLI flags (after verification), host readiness event (after verification), themes, CI/Release.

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
