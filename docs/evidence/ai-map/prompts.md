# AI map experiment — step 2 image-edit prompts

Control: the frozen unlabelled daytime capture of the current map from step 1 (`docs/evidence/ai-map/control/.work/01-app.png`, no dashboard, pin or text baked in). One edit per direction, same model, size and aspect. Never use a previous edit as the next input.

Target outputs (all same dimensions/aspect as the control, **1440x833**, 16:9-ish):

- `docs/evidence/ai-map/candidate-A-enhanced.png`
- `docs/evidence/ai-map/candidate-B-illustration.png`
- `docs/evidence/ai-map/candidate-C-cinematic.png`

Note on the approved Unfolded dashboard mockup (`docs/art-direction/concepts/atlas-focus-unfolded.png`): keep it beside the review sheet as a **style reference only**. It is never a geography source; do not copy its streets, buildings, coastline or layout into an edit. Every prompt below is self-contained: attach the control frame as the reference image and paste the whole prompt.

## Shared instruction (reference only — already included in each prompt below)

```text
Edit the supplied control image as a reference-to-image edit. Edit that control only. Preserve its exact camera projection, crop, street network, building footprints and heights, roof silhouettes, tree distribution, sun direction and daylight. Use warm tan walls, varied neutral-toned roofs, crisp detail in the distance and gentle soft focus in the foreground. Do not add floors, pools, amenities, landmarks, lettering or UI. This is an artistic interpretation of our own rendered control, not third-party aerial imagery; do not copy another source. Output one image at the control's dimensions and aspect: 1440x833 (16:9-ish).
```

## Prompt A — Enhanced miniature (`candidate-A-enhanced.png`)

```text
Edit the supplied control image as a reference-to-image edit. Edit that control only. Preserve its exact camera projection, crop, street network, building footprints and heights, roof silhouettes, tree distribution, sun direction and daylight. Use warm tan walls, varied neutral-toned roofs, crisp detail in the distance and gentle soft focus in the foreground. Do not add floors, pools, amenities, landmarks, lettering or UI. This is an artistic interpretation of our own rendered control, not third-party aerial imagery; do not copy another source. Output one image at the control's dimensions and aspect: 1440x833 (16:9-ish). Direction A — Enhanced miniature: keep the miniature scale-model construction and massing exactly as supplied. Add subtle plaster grain to walls, soft parapet shadows, shallow facade recesses and irregular leafy edges around existing canopies. Improve material believability only; make no architectural or layout changes.
```

## Prompt B — Architectural illustration (`candidate-B-illustration.png`)

```text
Edit the supplied control image as a reference-to-image edit. Edit that control only. Preserve its exact camera projection, crop, street network, building footprints and heights, roof silhouettes, tree distribution, sun direction and daylight. Use warm tan walls, varied neutral-toned roofs, crisp detail in the distance and gentle soft focus in the foreground. Do not add floors, pools, amenities, landmarks, lettering or UI. This is an artistic interpretation of our own rendered control, not third-party aerial imagery; do not copy another source. Output one image at the control's dimensions and aspect: 1440x833 (16:9-ish). Direction B — Architectural illustration: render the same scene as a deliberate editorial illustration with finely drawn edges, layered botanical marks for the existing trees, quiet tonal washes and warm reflected light across walls and streets. Avoid heavy outlines and flat cartoon fills. Preserve every footprint, roof silhouette, road and tree position exactly; change only drawing and colour treatment.
```

## Prompt C — Cinematic world (`candidate-C-cinematic.png`)

```text
Edit the supplied control image as a reference-to-image edit. Edit that control only. Preserve its exact camera projection, crop, street network, building footprints and heights, roof silhouettes, tree distribution, sun direction and daylight. Use warm tan walls, varied neutral-toned roofs, crisp detail in the distance and gentle soft focus in the foreground. Do not add floors, pools, amenities, landmarks, lettering or UI. This is an artistic interpretation of our own rendered control, not third-party aerial imagery; do not copy another source. Output one image at the control's dimensions and aspect: 1440x833 (16:9-ish). Direction C — Cinematic world: push the control toward luminous architectural realism with natural surface variation on walls and roofs, rich foliage texture on existing canopies, soft contact shadows where buildings meet the ground, and a warm sunlit grade matching the control's midday direction. Keep the same lens, framing and geometry; do not invent balconies, extra floors, pools, amenities or landmarks.
```
