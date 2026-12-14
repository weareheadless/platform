# AI map experiment — owner decision

**Owner verdict (2026-12-14): C · Cinematic world is the way.**

## What “fails” meant

The framing gate in `AI_MAP_EXPERIMENT.md` is a proposed **registration** check, not a style
rejection. It asks whether an edit can be laid over the control as a geographic surface:
at least 9 of 10 landmarks within 1% of frame width, focus within 0.5%.

Measured by `measure_alignment.py` after normalizing the 1536×864 model outputs to 1440×833:

| Edit | Landmarks within 1% width | Focus drift | Framing gate |
| --- | --- | --- | --- |
| A · Enhanced miniature | 9 / 10 | 0.14% | pass |
| B · Architectural illustration | 5 / 10 | 0.73% | fail |
| C · Cinematic world | 0 / 10 | 1.42% | fail |

C's global framing is shifted by roughly 15–29 px (about 1–2% of the frame width) versus the
control, so painting C's pixels back onto map coordinates would misplace roofs and streets.
That is the only sense in which it fails. It does not reduce C's value as art direction.

## How C is used now

- C is the **visual target and material/light source** for the one-block moving prototype:
  warm sunlit grade, natural wall/roof variation, rich foliage and soft contact shadows.
- **Do not project the generated still onto the map.** The existing geometry stays; only a
  small reusable material kit (surface/lighting treatment) is derived from C.
- No per-building or per-tile generation. No visitor-facing inference. The cost model is in
  `COST_ESTIMATION.md`; the approved $1 experiment cap is spent/committed with no retries.
- Next gate: a local, reversible A/B prototype on one block, default off, proving UV stability,
  no swimming/repetition in motion, night-lighting compatibility, frame-time and phone cost.
