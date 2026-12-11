# Clio motion and generative art — experimental context

Status: **experimental, not production design.** This document records the direction, boundaries and experiment plan for the `experimental/motion` workstream. [DESIGN.md](DESIGN.md) remains the production interface specification and currently excludes decorative elements and transition animation. Nothing here authorizes a production change; any adoption requires an explicit DESIGN.md amendment approved separately. Engineering and security invariants remain owned by [AGENTS.md](../AGENTS.md).

## Direction change (2026-12-09): rich idle art

Supersedes the minimal, sparse direction below for idle screens. The earlier sections are kept as history.

- **Scope:** idle/empty screens only (no book open). Reading surfaces are unchanged and keep every boundary in this document.
- **Look:** rich, organic generative art. Dense, flowing, shaded streamlines with varying density and line weight, producing light and shadow (reference: dense black/white flow-line art). Light and Dark are both first-class.
- **Engine:** the flow field family, as the new `dense` lab engine (`src/ambient/engines/denseFlow.ts`). The sparse `flow` engine stays in the lab as a reference only and is not tuned further. The topography speed-up is paused; its engine stays in the lab.
- **Limits lifted for idle screens only:** the sparse-ink rule and the ≤1.5:1 contrast cap. Ink mixes from `--app-bg` toward the chrome text colour (`createRichPalette`, default strength 0.85).
- **Legibility:** UI text such as the footer prompt must stay legible. It sits on its own opaque surface; any chrome drawn over the idle art without an opaque surface needs a check at integration (M1).
- **Cost model:** render the dense image once, in bounded slices across frames (the first image grows visibly), then animate cheaply. Evolution builds the next generation offscreen in slices and crossfades it in with one blit per frame, then holds still at zero cost. All existing pause rules still apply: zero frames while hidden, unfocused, settled or under reduced motion, and resume only on a host signal.
- **Reduced motion:** one still frame, shown at once without animation. If no image is complete yet, it is prepared offscreen in the same bounded slices (scheduler-driven, only while reduced motion is the sole pause reason, stopping when hidden or unfocused), with no single long block; then zero frames.
- **Image quality rules:** a minimum line spacing and clearance so the densest areas never merge into a grey sheen (line width is also capped relative to local spacing), and a minimum line length so short edge stubs are dropped.
- **Unchanged:** no kinetic typography, no publication text, no document data, independence from PDF.js and Foliate, and the ownership, lifecycle and security boundaries below.

## Decided (2026-12-09): the idle screen is a "personal reading room"

The idle screen (no book open) is a stage that plays one source: calm, personal, changing over minutes, and stopping when not looked at. Easing from the stage into the book being opened is a later step and not part of the lab work so far.

- **Sources:**
  - **Dense generator:** the default (`dense` engine).
  - **Still images:** first-class.
  - **Animated images (WebP/GIF):** capped at 720p and 15 fps, with a cost note. The cap means at most 1280 px on the long side and 720 px on the short side, with no frame shorter than 66 ms. Size and frame timing are read from the file headers. An animation over the cap, or one whose timing cannot be read (APNG, AVIF sequences), is shown as a still with the cost note instead of animating.
  - **Video:** only where the platform can play it. Support is decided from `canPlayType` before any source exists, and a refused source is never assigned to the element. WebKitGTK 2.54.2 aborts the whole web process when a media source is attached without the required GStreamer plugins (observed with `gst-plugins-good` absent). Where no video type is playable, video is disabled with a note, and a stored video choice falls back to the generator.
- **One pause owner:** the scheduler owns pause state for every source. Only the shown source moves, and only while the scheduler runs. Images and video pause under the same rules as the generator: hidden, unfocused, settled and reduced motion.
- **Pausing an animated image:** it is drawn to a canvas, then the `<img>` stops rendering, which stops WebKit decoding it.
  - A visible pause (settled, unfocused) dissolves into the still over 1 s. The animation keeps playing underneath for that second only.
  - A hidden or reduced-motion pause is instant, and a fade in progress ends at once if the window becomes hidden. Resuming during a fade cancels it.
  - Known limit: canvas `drawImage` of an animated image draws its first frame (HTML spec, observed in WebKitGTK), so the still is frame 0, not the frame on screen. The fade softens the jump.
- **Switching sources:** a crossfade of a few seconds (lab default 3 s). The incoming layer fades in over the outgoing one, which stays opaque underneath and is hidden when the fade ends. Under reduced motion the switch is instant.
- **Lab persistence:** the chosen source and its settings persist (lab `localStorage`, read as unknown and validated). A picked local file persists in the lab's IndexedDB.

### Measured CPU (2026-12-09)

**Method:** utime and stime from `/proc` for the WebKit process tree (UI and web processes), as % of one core. Windows are 60 s, or 8 s for the pause cycles. The setup is WebKitGTK 2.54.2 with software rendering on isolated Xvfb, a 1440×800 stage, and synthetic test content. Xvfb is reported separately and is not a real compositor.

| Source | WebKit + UI processes (% of one core) | Xvfb (% of one core) |
|---|---|---|
| Dense generator (growing, then building the next image) | 3.9–5.4 | 1.2–1.3 |
| Still image, 1920×1080 WebP | 0.7 | 0 |
| Animated WebP 1280×720, 15 fps (within the cap) | 36.5 | 7.3 |
| Animated GIF 960×540, 15 fps | 23.2 | 5.2 |
| Animated WebP 1920×1080, 12 fps, animating (before the cap) | 44.5 | 4.5 |
| Same, with CSS blur 8 px | 45.5 | 4.4 |
| Same file over the cap (shown as a still) | 0.3 | 0 |
| Capped animation paused: settled / unfocused / hidden / reduced motion | 0.4–0.6 | 0 |
| Floor: lab hidden, nothing running | 0.3 | 0 |
| Video (H.264, VP9, AV1) | not measurable: the web process aborts without GStreamer plugins | — |

**Pause and resume** for the capped WebP, as running / paused / resumed:

| Pause reason | Running | Paused | Resumed |
|---|---|---|---|
| Settled | 39.2 | 0.6 | 36.0 |
| Unfocused | 34.3 | 0.5 | 35.7 |
| Hidden | 29.6 | 0.4 | 34.6 |

**Cost note:** animated images decode every frame in software. Even within the cap, an animation costs about 7 times the dense generator on this reference setup. A still image or a paused source costs almost nothing.

**Video still needs:**
- The GStreamer plugins `gst-plugins-good` (containers and the audio sink whose absence aborts WebKit) and `gst-libav` (decoders), plus a runtime element check before video is offered. The `canPlayType` gate alone cannot catch a system that reports support but lacks the audio sink.
- Measurement of CPU per codec, the loop seam and native pause behaviour, once playback works.
- For real user files: a narrow asset-protocol scope, `media-src` on the main window only, and file-picker capabilities. None of this is applied, and it needs separate approval.

## Motion v1 idle-screen module (2026-12-11): ready to move into Core

`src/ambient/idle/` is one self-contained module for Core to mount behind a setting later. It imports only `src/ambient/core/` and the dense-flow engine (`src/ambient/engines/denseFlow.ts`, `types.ts`): no packages, no lab code and no reader code, which a test enforces. The lab keeps its own copies of what the module dropped: the sheen contours and Canvas 2D particles (`lab/stream/contours.ts`, `earthParticles.ts`) and the Hobbs flow-curve stills.

```ts
const idle = mountIdleScreen(element, { style: "contours", theme: "steel" });
idle.setStyle("hair"); idle.setTheme("gold");
idle.wake();                         // host input: resume, easing back in after settling
await idle.fadeOut("#f7f7f7", 400);  // soft hand-off: fade to a colour, then zero frames
idle.unmount();                      // stops every frame, timer and observer, and removes the stage
```

**Library** (`IDLE_LIBRARY`: group, name and one-line description per style; the idle lab panel lists it):

| Group | Style | Name | Renderer |
|---|---|---|---|
| Moving | `contours` (default) | Living contours | WebGL |
| Moving | `streaks` | Streaks | WebGL |
| Moving | `hair` | Hair | WebGL |
| Still | `dense` | Dense flow | Canvas 2D, the M0 "dense flow (idle)" picture |

- **Themes:** the 10 metal themes for every style, Steel by default. Mono stays in the lab as a reference. There is no sheen in the module (no option).
- **Fallbacks:** without WebGL, or when the system prefers reduced motion, the dense-flow still is shown in the chosen theme (`getState().effective` is `dense`, `fallback` says why). There is no Canvas 2D moving fallback.
- **Options:** read as unknown. Any invalid value takes its default. `maxFps` (10–60, default 30) caps display frames. The idle lab takes it as `?maxFps=60`.
- **Theme changes in place:** contours change colour at once. Streaks and hair change background at once, and their existing trails fade out in the old colours. The still is rebuilt (or taken from the cache) and crossfaded in.
- **Switching styles:** a crossfade of 3 s, instant under reduced motion. The outgoing layer stays until the incoming one has something to show.
- **Pausing:** one scheduler. Zero frames while hidden, unfocused, settled, finished (a still) or under reduced motion. The stage also stops while the host is off screen (IntersectionObserver). Animated styles stop on battery where `navigator.getBattery` exists.
- **Settling:** after 3 minutes without `wake()`, the art clock eases to a stop over 4 s and the scheduler settles (zero frames). `wake()` eases the motion back in over 1.5 s from where it is, so a wake while moving causes no dip. Trails do not fade while the art clock stands still.
- **Soft hand-off:** `fadeOut(toColor, ms)` fades an overlay to the colour (instantly under reduced motion), then stops all frames and resolves. Unmount afterwards.
- **Boundaries:** the stage is `aria-hidden` and has `pointer-events: none`. It registers no input listeners; the host calls `wake()`. The host element must be positioned.

### Smooth motion at a low cost

Heavy work and drawing are separate. Drawing runs on display frames, paced by the core scheduler on rAF at the largest integer divisor of the refresh rate not above `maxFps` (60 Hz: every frame; 120 Hz: every 2nd; 144 Hz: every 3rd). The scheduler measures the refresh interval over a short warm-up after each resume, then sleeps on a timer through skipped frames, so they cost no wakeups.

- **Contours** (`contourField.ts`): the field is computed at low resolution (one node per 6 CSS px) as keyframes 0.25 s of art time apart, into float textures (packed 16-bit RGBA8 where float is unavailable). Each display frame blends two keyframes and draws crisp isolines at full device resolution, with B-spline bicubic sampling. Each keyframe is computed one frame ahead of need.
- **Streaks and Hair** (`windGl.ts`, interpolated mode): particles step at 15 Hz of art time. Each display frame stamps the interpolated positions (one stamp per 1/60 s of art time) and fades the trails by that frame's time. Trails are half-float, because 8-bit fading cannot express slow fades at 60 fps; where half-float is not renderable, 8-bit trails fade at the 15 Hz step rate.
- **Dots (lab preset):** the stutter (bursts, pauses, then smooth fading) came from dot spacing counted in frames, `round(spacing / (speed × 0.8 × dtAvg))`, recomputed every frame. Timer-versus-display jitter (66.7 / 83.3 ms) changed the modulus, which reshuffled every particle's stamp phase. Dots and pulses are now timed in art seconds (a particle stamps when `floor(t / period + phase)` changes). Replaying the rule on jittered frames gives a steady stamp rate (1.2% variation, no empty frames). Lab CPU is unchanged: 12.1% against 11.9% before, within run-to-run noise.

### The dense-flow still

- Built off-screen at full device resolution over a screen-sized scene, in slices of at most 8 ms per frame, and faded in once when finished: there is no draw-in.
- **Cache** (`stillCache.ts`): finished pictures are kept per style, theme, scene size, resolution, seed and algorithm version, in memory and as PNG in IndexedDB, the 8 most recently used. Stored records are validated as unknown. Without IndexedDB the cache works from memory alone. A built picture is encoded only after its fade-in.
- **Cold start:** the theme background shows at once, and the still fades in when ready.

### The window is a frame onto a fixed scene

The scene is anchored at the host's **top-left** corner. Resizing shows more or less of the same scene and never restarts it. Moving the window carries the art with it, with no position tracking.

- **Contours:** the shaders work in scene coordinates (CSS px from the top-left), and the vortex centres are placed over a screen-sized scene. The canvas grows at once in 256 px steps and is redrawn in the same task, so no empty frame is shown. It shrinks back after 1 s without resizing.
- **Streaks, hair and the still:** they hold state over a fixed scene area: the larger of the screen and the host, rounded up to 64 px. The stage clips it, so resizing within the screen does no work at all.
- **A host larger than the screen:**
  - Streaks and hair: once resizing has paused for 300 ms, the trail texture is copied into a larger one, the particle positions (current and previous) are rescaled, and the flow field is extended. A larger field repeats a smaller one exactly where they overlap. Nothing on screen moves.
  - The still: once resizing has paused for 500 ms, a larger still is built (or taken from the cache) and crossfaded in.
  - Until then, the newly uncovered strip shows the theme background.
- **Buffers:** contours and the still draw at full device resolution; streaks and hair at 0.5×. Particle counts scale with the scene area (lab density: 10,000 streaks or 7,000 hair particles per 1440×900). No buffer side exceeds 8192 device px.
- **Known limits:** streaks, hair and the still cost in proportion to the screen, not the window. A change of device pixel ratio (moving to another monitor) keeps the existing buffers.

### Measurements (2026-12-11)

**Method:**
- Setup: WebKitGTK 2.54.2 under the Python GObject harness (`scripts/idle-resize-harness.py`), on an isolated Xvfb with a 1920×1080 screen at scale 1. Mesa renders WebGL in software (llvmpipe, no DRI3). There is no window manager, so the harness re-focuses the window after each resize.
- Lab page: `idle-lab.html`, dev only. The harness turns off the lab page's input wake (`wake=0`), since resizing under the pointer would otherwise wake the art.
- CPU: `/proc` utime + stime, as % of one core, for the harness's process tree (UI, web and network processes) and for Xvfb. Frame spacing: the module's own intervals between drawn frames.

**Smoothness (steady, 1000×700), WebKit with UI / Xvfb:**

| | Before (15 Hz timer) | 60 fps | 30 fps |
|---|---|---|---|
| Contours | 11.3 / 2.1; frames every 81 ms | 30–32 / 12–13; every 17 ms (p95 18) | 21.6 / 5.0; every 32 ms |
| Streaks | 11.6 / 1.9; every 81 ms | 36–38 / 14–16; every 17 ms (p95 19) | 22.5 / 4.8; every 32 ms |
| Hair | 11.9 / 2.0 (lab) | 36–38 / 15–17; every 17 ms (p95 19) | 22.4 / 4.9; every 32 ms |

The cost here is per displayed frame, not the art's work (≤ 2 ms per frame). A WebGL canvas that only clears costs 29.5 / 11.7 at 60 fps, 17.5 / 4.7 at 30 fps and 12.3 / 2.5 at 15 fps, and an empty rAF loop costs 6.9 / 0. On this software-rendered setup, 60 fps cannot stay within the old CPU, so the default is 30 fps until 60 is compared on real hardware.

**Dense-flow still (1920×1088 at 1×):** cold build 0.33 s from mount to ready (longest slice 8 ms, longest frame gap 17 ms), PNG encode after the fade 211 ms; from disk 37 ms; from memory 41 ms. Holding: 6.0 / 0.

**Behaviour:** settle eases out over 4 s, then 0 frames (3.5–4.3 / 0); wake reaches full speed in 1.5 s. `fadeOut` resolves at 601 ms for 600 ms, reaches the colour, then 0 frames; under reduced motion, at once. Reduced motion and WebGL disabled in WebKit both show the dense still (built in 0.36 s), for every requested style.

**Resize (drag 6.2 s at about 30 Hz, 1000×700 → 1700×1000 → 700×500 → 1000×700; then 2400×1300):**

| | Contours | Streaks | Hair | Dense still |
|---|---|---|---|---|
| Rebuilds during the drag | 0 | 0 | 0 | 0 |
| Longest frame gap, drag | 34 ms, none over 50 | 32 ms, none over 50 | 33 ms, none over 50 | 18 ms, none over 50 |
| CPU during the drag | 65 / 18 | 70 / 22 | 69 / 21 | 42 / 13 |
| Larger than the screen | grow, 4 ms; gap 41 ms | extension 35 ms; gap 44 ms | extension 26 ms; gap 33 ms | new still crossfaded in (built in 0.49 s) |
| Pixels changed after grow / shrink / back / move | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

The phase-1 control (page with nothing mounted) costs 41 / 17 during the same drag, mostly GTK and WebKit relayout.

## Confirmed direction (superseded for idle screens, 2026-12-09)

- Ambient idle animation first.
- Initial experiments: flow fields and typographic topography.
- Visual identity: minimal, terminal-brutalist.
- No kinetic typography. Never morph, merge, disintegrate or otherwise transform document text.
- Exact publication text remains readable and unchanged.
- Short glyph/line fades are a possible later experiment, not the initial focus.
- Animation is independent of PDF.js and Foliate rendering.
- Performance, reduced motion and battery consumption take priority over visual richness.
- Document/mode switching animation is deferred until the two-reader workspace problem is solved.

## Visual vocabulary — experimental hypothesis (superseded for idle screens, 2026-12-09)

**Not an approved production requirement.** The terminal-brutalist direction is confirmed; the specific vocabulary below is a working interpretation to be tested in experiments and revised:

- Monochrome line work on the existing application background; at most one accent drawn from existing chrome tokens (`--muted`, `--accent`).
- Hard-edged 1 device-pixel strokes, square caps, no glow, blur, gradients, bloom, shadows or 3D.
- Visible structure is acceptable: grid cells, quantized angles, stepped contours, character-cell alignment.
- Slow, low-amplitude change. Motion should be noticed on inspection, not demand attention.
- Low contrast against the background, staying below footer and Index text so it never competes with the "Ctrl+O Open PDF or EPUB" prompt or controls.
- Light and Dark application appearance are both first-class.
- Contrast hypothesis (experimental, untested): ambient strokes stay at or below roughly 1.5:1 against `--app-bg`, while controlled chrome text keeps its 4.5:1 target.

Experiments do not introduce fonts, colors or chrome into the production interface.

## Current state (audit, 2026-12-08)

- No motion or generative-art implementation exists. The branch has no motion-specific commits.
- Existing motion is functional only: Foliate's short smooth continuous-EPUB keyboard scrolling (disabled under reduced motion) and the loading spinner.
- `src/index.css` neutralizes CSS animations under `prefers-reduced-motion`; it does not affect script-driven (`requestAnimationFrame`) drawing.
- The no-document state is PdfReader's empty `.document-viewport` plus the footer prompt; there is no welcome surface.
- No existing test samples empty-state pixels.
- Clio has no wordmark or brand mark. The application icons in `src-tauri/icons/` are the default Tauri icon.
- The UI typeface is not guaranteed. The stack requests `Inter`, which is not bundled; on the audited Linux machine it falls back to Noto Sans, and other platforms resolve differently. Any letterform rendered from a system font is therefore machine-dependent.
- The production build lists its pages explicitly (`index.html`, `epub-reader.html` in `vite.config.ts`). TypeScript checking includes `src/`.
- The existing native runtime tests build disposable Vite bundles and load them in WebKit2GTK 4.1 through Python GObject bindings.

## Architectural boundaries

### Ownership

- Motion lives in its own module (proposed `src/ambient/`). It does not import from or reach into `src/pdf/`, `src/epub/` or `src/reader/`.
- It never mounts inside `.document-viewport`, `.pdfViewer`, a Foliate renderer or a publication document.
- It registers no keyboard, focus, wheel or pointer handlers. `reader/interactions.ts` remains the single keyboard router.
- It does not touch PDF.js tasks, canvases or recoloring, the Foliate session, CFI persistence or reader preferences, and it creates no persisted state.
- Any future in-content effect (glyph/line fades) may use only reader-owned layers (search/highlight overlays, Foliate's overlayer). It must not inject publication script, alter publication text or styling, or weaken the sanitized CSP and sandbox.

### Idle signal (for later integration, not M0)

- `App.tsx` can derive idle as: no `documentName`, no `activeEpub`, no `pendingPdfSource`. This covers PDF and EPUB without changing either reader.
- In native Tauri each EPUB opens a separate `epub-N` window while the main window shows an empty PdfReader. That state is not idle.
- The idle definition must stay in `App.tsx` so the document-workspace work can change it without touching the motion module.

### Lifecycle

- One canvas, 2D context, no dependencies, no workers (the EPUB window CSP sets `worker-src 'none'`; the module must not assume workers).
- Stop all frames on deactivation, unmount, `visibilitychange` (hidden) and window blur. No stale frame may draw after deactivation.
- Reduced motion: query `matchMedia("(prefers-reduced-motion: reduce)")` from script, follow changes, and render one still frame.
- Settle to a still frame after a bounded active period; resume only on a host-provided signal, not on its own input listeners.
- Rendered beneath the footer, Index, error banner and loading indicator; `pointer-events: none` and `aria-hidden`.

## Performance and battery budget — experimental hypothesis

Decided (2026-12-09) for the dense idle engine: the 2 ms p95 budget applies per update while it grows or builds the next generation (the no-readback lab measure, CPU-only WebKitGTK as the reference worst case), and no single update should exceed about 4 ms; reports give the max as well as p95. Slower growth is acceptable. Holding a finished image costs no drawing at all.

**Not an approved production requirement.** These are proposed starting targets for measurement; M0 results may revise them:

- Frame cap ≤ 30fps; prefer slower evolution (5–15 updates/s) where the aesthetic allows.
- Internal buffer resolution ≤ 0.5× device pixels, scaled by CSS, unless 1-pixel line quality demonstrably requires more.
- Per-frame work bounded independently of window size where possible (fixed grid or particle counts, scaled stroke spacing).
- Median frame cost ≤ 2ms and p95 ≤ 4ms at 1440×800 in WebKitGTK.

Independent of the hypothetical targets, these are boundary requirements:

- Zero frames while hidden, blurred, settled or under reduced motion.
- Unverified: WebKitGTK `requestAnimationFrame` throttling in hidden/occluded windows and 2D canvas acceleration. Pausing must not depend on either.

## Risks

- **Production policy:** DESIGN.md excludes decorative elements and transition animation; adoption needs a separate design decision.
- **Battery/CPU:** a perpetually animated idle surface in a reader is a real cost; settling and pausing are requirements, not polish.
- **Renderer performance:** unmeasured WebKitGTK 2D canvas cost; full-canvas trail fading is expensive at HiDPI.
- **Native window model:** the separate EPUB window makes "idle" ambiguous and may change with the document workspace.
- **Accessibility:** contrast against chrome text; script-level reduced motion; must not create focus targets or live regions.
- **Scope drift:** typographic topography must not slide into kinetic typography or use publication text.

## Experiment plan

### M0 — motion lab (in progress: lab implemented 2026-12-09; WebKitGTK measurements pending approval)

Goal: decide between flow field and typographic topography on aesthetics and measured cost, without touching the application.

Scope:

- A dev-only lab page (e.g. `motion-lab.html`) excluded from the production build inputs, plus `src/ambient/`.
- Shared seeded, deterministic core: field function, palette from fixed Light/Dark token values, frame scheduler with cap, reduced-motion still frame, settle timer, pause/resume.
- Engine A, flow field: sparse streamlines integrated through a slowly evolving noise field; optional angle quantization for the brutalist character. No particle-trail fading.
- Engine B, typographic topography: isolines over the page-texture field (below) via marching squares on a fixed grid; stepped contour levels.
- No changes to `App.tsx`, readers, CSS, tests or Tauri config.

### Topography field source — decided for M0

**Decision:** M0 uses the abstract page-texture field (option B). The terrain is the abstract typographic colour of a page, not letters.

- **A1, Clio wordmark distance field — excluded:** no Clio mark exists, and creating one is a production identity decision.
- **A2, system-font letterform distance field — excluded:** non-deterministic across platforms and installed fonts, and it would make an incidental fallback font the brand.
- **A3, grid-constructed letterform with no font — deferred:** reconsider only after a separate brand-mark decision. It must never use system fonts or the Tauri icon.

Letterform-centred contours on the idle surface would also sit too close to the excluded text-morphing direction.

Page-texture field definition:

1. Static, seeded base computed once per size: horizontal bands on a baseline rhythm (line pitch a multiple of the 8px spacing step), paragraph blocks with seeded ragged-right line lengths, indents and paragraph gaps, optionally a two-column layout. The mask is blurred once, turning text blocks into hills and white space into valleys.
2. Drift: a low-amplitude, low-frequency noise term over time, plus an optional slow contour-level shift.
3. Contours: marching squares at about 8–12 stepped levels on a fixed grid of 8 CSS px cells.

Hard rules:

- No glyph or letter shapes and no real text.
- No publication or document data of any kind.
- The base layout never animates; only the drift and level shift move.

Rough, unmeasured estimate: about 18,000 cells at 1440×800, so roughly 200,000 cell evaluations per update.

### Engine contract

Every engine implements the same operations:

- `init(size, seed, palette)`: precompute buffers.
- `update(t)`: advance the field.
- `draw(ctx)`: render the current state.
- `still(t)`: draw the reduced-motion frame.
- `dispose()`: release buffers.

Engines receive no events, no document state and no reader references. The topography engine takes its scalar field through a field-source interface, so a later source (for example A3) needs no engine change.

### Fairness rules

Both engines run with the same seed, viewport, palette, stroke weight, internal resolution scale, frame cap, update rate and settle period. They are tuned to roughly equal ink coverage (fraction of non-background pixels, measured in the lab only), so the comparison judges character rather than density.

Flow-field specifics: streamlines seeded on a jittered grid, separated by a coarse occupancy grid so the result is sparse, even line work rather than particle soup; fixed maximum line length; optional 8- or 16-direction quantization; rebuilt at 5–15 updates per second; no trail fading.

### File layout (created for M0)

- `motion-lab.html`: repository root, served by the dev server only and not added to the production build inputs.
- `src/ambient/core/`: `rng.ts` (seeded generator), `noise.ts` (own implementation, no dependencies), `scheduler.ts` (frame cap, hidden/blur pause, settle timer, reduced motion), `palette.ts`, `marchingSquares.ts`.
- `src/ambient/engines/`: `flowField.ts`, `topography.ts` (field-source interface), `pageTextureField.ts`.
- `src/ambient/sources/`: `mediaSupport.ts` (video capability gate), `videoLoop.ts`, `imageLoop.ts` (pause to a still, 1 s fade), `animationInfo.ts` (GIF/WebP header inspection, 720p/15 fps cap).
- `src/ambient/lab/`: plain TypeScript controls and metrics readout, no React. `config.ts` validates URL and stored settings: defaults, then stored settings, then URL parameters.

### Measurement notes

- Frame cost is measured in script around update and draw (median, p95, active frame rate). It excludes compositor/GPU time; results must state that limitation.
- Pause verification counts scheduled frames while genuinely hidden, blurred and settled.
- Reduced motion is exercised through a lab override, labelled as such, not as evidence that the OS preference is honoured.
- WebKitGTK runs reuse the existing WebKit2GTK harness pattern.

### Decision rubric (proposal)

- Hard gates for both engines: zero scheduled frames while paused; no text or letter shapes; footer prompt legibility unaffected.
- Judgement: character against the terminal-brutalist hypothesis, cost against the budget hypotheses, and tuning risk.
- Output: a short written recommendation.

### Minimum comparison deliverable

1. Both engines rendered with the same seed, viewport and palette, switchable in the lab page, in Light and Dark.
2. A reduced-motion still frame for each engine.
3. Frame-cost measurements per engine in WebKitGTK at 1000×700 and 1440×800: median/p95 frame time and active frame rate.
4. Confirmation that pause (hidden/blur/settle) produces zero scheduled frames.
5. One still capture per engine/appearance for review, explicitly not evidence of native input or accessibility behavior.
6. A short written comparison: character, legibility of nearby chrome, cost, tuning risk, and a recommendation.

Items 3–5 require running the lab page in WebKitGTK, which needs separate approval to launch GUI processes.

Out of scope for M0: app integration, idle detection, glyph/line fades, document/mode transitions, DESIGN.md changes.

### M1 — idle-surface integration (after M0 decision)

Mount the chosen engine in `App.tsx` behind an experimental flag while idle; focused tests for activation across open/close/replace/native-EPUB-window, frame cancellation and reduced motion; draft DESIGN.md amendment for separate approval.

### Later

Short glyph/line fades limited to reader-owned layers. Document/mode transitions remain deferred until the two-reader workspace is resolved.

## Resolved decisions

- Topography field source for M0: abstract page-texture field (B). A3 deferred pending a brand-mark decision; A1 and A2 excluded.
- M0 lab implementation: plain TypeScript, no React.
- M0 approved and started (2026-12-09): dev-only `motion-lab.html` plus `src/ambient/` on this branch.

## M0 implementation notes

- Lab: `bun run dev`, then `/motion-lab.html`. Configuration is in the URL query (for example `?engine=topo&appearance=dark&viewport=1440x800&panel=0`), so runs are reproducible. URL parameters override the settings persisted in the lab's storage. `window.__clioMotionLab` exposes state, cost, palette, ink measurement and wake/start/stop for a harness.
- The production build inputs are unchanged; `bun run build` output contains no lab page or ambient code.
- Engine contract deviation: `still(ctx, t)` takes the context, because drawing needs one and engines hold no canvas.
- Fairness defaults: seed 1, 1-buffer-pixel strokes, 0.5× device resolution with pixelated scaling, 10 updates/s, 60 s settle, stroke contrast 1.3:1 (palette clamps to ≤1.5:1).
- Ink parity tuning (stroke length per area, path proxy measured in Bun): flow separation 16 CSS px ≈ 4.0%, topography 8 levels ≈ 4.2%. Real pixel coverage is measured in the lab only.
- Flow field samples its angle field once per update on a fixed 16 CSS px grid and interpolates; separation uses a 3×3 occupancy neighbourhood at separation/2.
- Topography visits each 8 px cell once per update and evaluates only the levels inside the cell's value range. The lowest level (0.14) sits above the drift amplitude (0.09), so white space stays empty.
- Indicative script cost in Bun/JavaScriptCore (no rasterization, not WebKitGTK evidence): at 1440×800, flow ≈ 2.7–4 ms median, topography ≈ 1.2–2.4 ms median. The WebKitGTK measurements in the minimum comparison deliverable (items 3–5) still need approval to launch GUI processes.

## Open questions

1. Idle scope: no-document surface only (recommended), or also inactive reading sessions?
2. Main window behavior while a native EPUB window is open: static frame or nothing?
3. Whether the original motion handoff document exists and should be reconciled with this one.
