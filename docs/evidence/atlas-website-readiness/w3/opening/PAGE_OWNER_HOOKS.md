# W3 world opening — page-owner integration hooks (early handoff)

Status: written before implementation so the page owner can wire `lib/explore-client.ts` without waiting for the renderer build. The renderer API is additive; existing `mountWorldV4(container, options)` callers keep working.

## What the renderer now does

- `mountWorldV4()` plays the full ground-led opening shot once the first live frame is created, on every normal visit (cold or warm) when no camera is being restored and motion is not reduced. Duration is finite (15.6 s); it never uses a timeout to pad and it stops on its own.
- `restore` / `restoreCamera()` (detail return, Back/Forward restore) skips the opening and preserves the exact camera.
- A deliberate user gesture (pointer/wheel/key/touch), `skipOpening()`, `restoreCamera()`, or `opening: "off"` stops the opening at the current pose and suppresses construction animation.
- `update({ view })`, `setView()`, `select(..., { frame: true })` and `update({ selection, view, frameSelection: true })` during the opening redirect the remaining curve from the current pose+velocity to the new destination (one shot, no jump).
- Reduced motion skips the opening and goes directly to the resting frame; hidden tabs pause the shot and render zero frames; a scenery stall at the gate holds the broader loaded view with the existing Retry UI rather than flying into missing ground.

## Recommended page call (normal engagement)

```ts
const world = mountWorldV4(container, {
  assetBase,
  locale: payload.locale,
  units: payload.units,
  view: worldViewFor(currentSlug),
  selection: selectionFor(currentSlug),
  // Only pass a saved/restored camera for an explicit return/Back/Forward restore:
  ...(isReturningToSavedCamera ? { restore: savedCamera } : {}),
  // opening defaults to "auto"; set "off" to skip (e.g. caller already knows it wants no shot)
  opening: "auto",
  // Optional real property coordinates for the opening pin layer (no fabricated pins):
  pins: payload.worldListings
    .filter((l) => Number.isFinite(l.lat) && Number.isFinite(l.lng))
    .map((l) => ({ id: l.slug, slug: l.slug, name: l.title, lng: l.lng, lat: l.lat })),
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  autoStart: true,
  onEvent: handleWorldEvent,
});
```

**Warm revisits vs return:** the current page uses `restore: pose ?? restoredPose()`, and `pose` can be populated from session storage on a warm revisit. That would suppress the full opening on a warm visit. To keep the full opening on warm visits while preserving detail/Back camera return, pass `restore` only when returning from a detail page or from a history popstate/state restore (`history.state.atlasExplore.pose` for the same `urlKey`, or the `atlas:explore:return` record), not for a plain warm engagement. A warm revisit with no return record should omit `restore` and let the opening target the current view/selection.

## New options (additive)

| option | type | meaning |
| --- | --- | --- |
| `opening` | `"auto" \| "off"` | `"auto"` (default) plays the bounded shot on a normal visit without `restore`; `"off"` starts at the resting frame. |
| `pins` | `{ id?: string; slug?: string; name?: string; lng?: number; lat?: number; anchor?: [number, number] }[]` | Real coordinates only. Pins rise from their real anchors during the approach/close pass; no coordinates means no pin. Never pass synthetic placements. |

## New handle hooks

```ts
handle.skipOpening(): WorldV4State;                 // settle immediately at the destination (no replay)
handle.replayOpening(opts?: { immediate?: boolean }): WorldV4State; // optional explicit replay (deliberate user action)
handle.getOpening(): WorldV4OpeningState | null;    // live phase/progress/waiting/held/pins
```

`WorldV4State` gains `opening: WorldV4OpeningState | null` with `{ active, phase, elapsedS, durationS, progress, waitingForScenery, held, heldReason, interruptedBy, pinProgress, pinsVisible, restView, redirects }`.

## New events (via `onEvent` and `handle.on`)

- `opening-start` `{ durationS, restView, profile }`
- `opening-phase` `{ phase, elapsedS }` (`approach` → `close-pass` → `climb-out` → `redirect` → `end`)
- `opening-redirect` `{ toView, elapsedS, durationS }`
- `opening-interrupted` `{ reason, elapsedS, phase }`
- `opening-held` `{ reason, elapsedS, phase }`
- `opening-end` `{ durationS, restView }`

No page URL/history/filter ownership changes. The page remains the source of truth for selection, locale, units, clock/effects and history; the world still emits `viewchange`/`selectionchange` as before.
