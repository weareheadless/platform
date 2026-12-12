# Atlas — the shipped default

This directory is the default-look evidence for `feat/first-light`: the model material on the
site's own URLs, with no `?look=model` prototype door.

## What changed

- `front/src/designs/atlas/lib/map-client.ts` reads `?look=landscape` only as the A/B door. The
  default is the model look; `?day=landscape` still swaps the day material inside it.
- The reading pages' dot matrix is rebuilt in the clock's colours. The old ivory `dots-land` /
  `dots-sea` pattern was left over the clock's dark fill, which turned night labels light on a
  light map. The pattern is now `model-earth-…`, `model-water-…`, `model-beach-…` and is
  re-pointed on every clock state.
- The prototype `first-light-shade` source is registered only when `shadeStrength` is above a
  visually zero 2% threshold. At midday and at night the layer is absent, so its PMTiles header
  is not requested at all; at golden hour it is visible and fetches only the tiles in the
  window.
- The home background keeps its ivory reading veil; its secondary ink is deepened for the
  clock's day and night so the lead and figures keep contrast.

## Surfaces

`surfaces/` carries 20 stills: five surfaces × real clock / forced 23:00 × desktop 1440×900 /
phone 390×844. `region-landscape-desktop.jpg` is the `?look=landscape` A/B.

| surface | URL | variant |
|---|---|---|
| home background | `/` | dots |
| region | `/map` | dots |
| city | `/map?city=tulum` | dots |
| area | `/explore?city=tulum&hood=aldea%20zama` | coast |
| listing/detail | `/map?city=tulum&dev=yuum-lum` | dots |

`surfaces/metrics.json` records the look, clock label and state, zoom, centre, pattern ids, label
colour and shade state for every frame. The console 404 is the missing
`atlas-plates/.../tulum/plate-1600.avif` preview plate, not a map asset.

## Cold start

`cold/cold.json`; three interleaved runs per case, fresh context, `Network.setCacheDisabled`,
`prefers-reduced-motion` so both looks open at the destination camera. `usefulAt` is the map
handover, bytes are `encodedBodySize`.

| time | look | usefulAt | total bytes | first-light bake |
|---|---|---|---|---|
| 12:30 | model | 3,563 ms | 4,422,102 | 0 requests, 0 B |
| 12:30 | landscape | 3,507 ms | 4,422,102 | 0 |
| 08:00 | model | 3,747 ms | 5,196,414 | 76 requests, 782,188 B |
| 08:00 | landscape | 3,981 ms | 4,422,102 | 0 |

Noon delta: **0 B**, **+56 ms** (within run-to-run noise). Golden delta: **+774 KB**,
**−234 ms**; the shade tiles load after handover, so they do not delay the map.

## Suites

Run against the default URL with no look query. Logs in `suites/`.

| suite | result |
|---|---|
| journey | 3,675 assertions passed |
| arrival | passed, 22.8 s |
| workspace | 11 checks passed on rerun; first run hit the known frame-sampler flake |
| capture | 8/8 stills |

The 23:00 recapture is **not byte-identical** to `clock/23-00.jpg`: the night material is
pixel-identical outside two live price labels, which moved from `$288,623` to `$289,198` and
from `$215,789` to `$216,214`. Every difference box is text-sized; the ground, sea, walls,
roofs and light are unchanged. `night-check/` carries the pair, the diff and the numbers.

## Files

- `surfaces/` — the 20 default stills, the landscape A/B still, and `metrics.json`.
- `cold/` — `cold.json`, every run and the medians.
- `suites/` — the four suite logs and `suites.json`.
- `night-check/` — the 23:00 pair, the diff and `night-check.json`.
