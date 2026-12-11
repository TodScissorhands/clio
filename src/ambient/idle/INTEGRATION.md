# Integrating the Motion v1 idle screen into Core

This module draws the art shown when no book is open. It has no dependencies, registers no input listeners and keeps no state outside its stage, apart from an IndexedDB picture cache (`clio-idle-stills`). Design and measurements: `docs/MOTION-GENERATIVE-ART.md`, section "Motion v1 idle-screen module".

## Files to copy

Copy these files with the same paths. Nothing else is imported (a test in `tests/ambient-idle.test.ts` enforces this):

```
src/ambient/idle/       index.ts layers.ts options.ts frame.ts field.ts streaks.ts
                        contourField.ts windGl.ts stillCache.ts
src/ambient/core/       scheduler.ts themes.ts palette.ts rng.ts noise.ts
src/ambient/engines/    denseFlow.ts types.ts
```

- Keep the ISC licence header in `windGl.ts` (adapted from Mapbox webgl-wind).
- The idle tests in `tests/ambient-idle.test.ts` (options, settle easing, cache keys, frame pacing, import boundary) copy over as they are.
- Do not copy `src/ambient/lab/`, `idle-lab.html` or `motion-lab.html`: they are dev-only.

## Mount when no book is open

```ts
import { mountIdleScreen, type IdleScreen } from "./ambient/idle";

// host: an element filling the empty reader area, with position: relative (or absolute).
const idle: IdleScreen = mountIdleScreen(host, storedIdleSettings /* unknown is fine */);
```

- Mount it while there is no committed document; the empty-state chrome stays on top. The stage is `aria-hidden` with `pointer-events: none`, so it never takes focus or clicks.
- Options are validated as unknown; anything invalid takes its default. Defaults: living contours, Steel theme, `maxFps` 30, settling after 3 minutes, a 3 s crossfade, and the system's reduced-motion preference.
- Use `idle.setStyle(...)` and `idle.setTheme(...)` for setting changes. They crossfade in place, so never remount for a preference change.
- It handles the rest on its own:
  - pausing when hidden, unfocused, off screen or on battery;
  - resizing without restarting the art;
  - reduced motion and missing WebGL, by showing the dense-flow still.

## Wake on input

The module does not listen for input; Core does. Call `idle.wake()` on user input while it is mounted. It is cheap, so calling it on every event is fine:

```ts
const wake = () => idle.wake();
for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) window.addEventListener(type, wake, { passive: true });
// remove these listeners when unmounting
```

After 3 minutes without `wake()`, the motion eases to a stop and draws no frames. `wake()` eases it back in over 1.5 s. Keyboard handling stays in `reader/interactions.ts`; the wake listener only observes input and never consumes it.

## Fade out when a book opens

Fade out only once the new document is committed (App.tsx's acquisition generation). An invalid or abandoned open keeps the idle screen as it is.

```ts
await idle.fadeOut(pageColor, 400); // fades to the page colour, then stops all frames
idle.unmount();                     // releases WebGL, observers and timers
```

- `fadeOut` is instant under reduced motion. Calling it again returns the same promise.
- Unmount once the reader's first page is painted; until then the faded stage shows only `pageColor`.
- Mount a fresh idle screen when the last book closes. The dense still comes from its cache, and the moving styles start at once.
