# Canopy fill data report

Pair fingerprint: `a462a1a40b5c`. `trees.fill.bin`: 67,298,232 bytes (sha256 `9e1c84b17c9009375561af8b6d61eeb106e1ec707b72afcbc3740494a3f31e5c`); `trees.fill.index.json`: 49,316 bytes (sha256 `3ae481027e0a87fc38d800ab691e56feda552566c3cde17283c68dc031e09d17`).

Added fill: 1,230,312. Hard caps: 2,500,000 additions and 90,000,000 bytes. Additions cap not hit (1,230,312/2,500,000); byte cap not hit (67,298,232/90,000,000 bytes). Close-pose z16 tile `16/16846/29012` / z14 `14/4211/7253` prefix N=2,000: 16,000 bytes before, 16,000 bytes after.

Generation was processed one z14 tile at a time; compact temporary stage files were used for global seed-thinning, avoiding an in-memory fleet-wide candidate list.

Per-town denominator and canopy share use WorldCover class pixels sampled at 10 m centres over the town square, nearest-town ownership. Closed-canopy share is the portion of tree-class sample points within 8 m of a crown edge (crown radius + 8 m).

| town | real | fill | total | trees/ha | closed before | closed after |
|---|---:|---:|---:|---:|---:|---:|
| tulum | 777399 | 52626 | 830025 | 74.3 | 65.7% | 71.7% |
| playa-del-carmen | 822005 | 126729 | 948734 | 96.7 | 62.7% | 76.1% |
| puerto-morelos | 381790 | 81527 | 463317 | 60.6 | 61.1% | 73.6% |
| cancun | 605175 | 216450 | 821625 | 92.1 | 53.9% | 77.3% |
| tulum-country | 591807 | 57218 | 649025 | 86.9 | 58.9% | 70.7% |
| tankah | 372825 | 32193 | 405018 | 52.8 | 70.2% | 75.0% |
| cozumel | 719855 | 46094 | 765949 | 70.6 | 71.1% | 75.4% |
| bacalar | 494024 | 376517 | 870541 | 45.6 | 46.8% | 77.6% |
| puerto-aventuras | 1733676 | 34603 | 1768279 | 128.5 | 80.4% | 83.0% |
| chemuyil | 351508 | 52389 | 403897 | 49.9 | 71.3% | 77.2% |
| isla-mujeres | 8248 | 8392 | 16640 | 107.3 | 35.3% | 80.9% |
| soliman | 2156 | 705 | 2861 | 208.2 | 13.9% | 69.2% |
| holbox | 57065 | 15421 | 72486 | 348.5 | 9.7% | 88.2% |
| mahahual | 264273 | 129267 | 393540 | 45.4 | 55.6% | 74.2% |

Previews: `fill-close.png`, `fill-coast.png` (archive crowns only; real green, fill amber).

## Integrity and filter evidence

The completed build log at 05:31 reports `real=7,181,967 candidates=1,230,312 fill=1,230,312 bytes=67,298,232`. The source used for that run (modified at 05:19, before the run started) applies nearest-town ±8 km ownership at candidate generation and rejects candidates within 4 m of WorldCover bare/sand or water pixel edges. The output has 701 contiguous tile ranges; index total, tile-count sum and binary size agree. Exact-record comparison with `trees.real.bin` confirms 7,181,967 preserved records and 1,230,312 additions; per-tile record order and radius checks pass.

**Density caveat:** the offline spacing check found 16 fill-to-fill pairs below 5 m within tiles (closest 4.777 m). The generator's 5 m spatial-bucket lookup checks only adjacent buckets; a follow-up change to inspect a two-bucket neighborhood and a rebuild are needed before treating the 5 m minimum-spacing criterion as fully verified. This pair is otherwise complete, but does not pass that spacing check.
