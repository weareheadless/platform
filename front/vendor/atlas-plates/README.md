# Atlas plates — versioned front source

Durable, git-eligible source for the Atlas plate image package, used by
`front/scripts/atlas-plates/build.mjs`. It is a **front release input**: a
front-only workspace (no ignored `dist/`) can generate and verify the same-site
package from this tree alone.

## Layout

- `PIN.json` — schema `atlas-plates-source/1`; names the active `set`/`version`
  (`f0a06e909cee`, the plate render's own content address, kept verbatim), where
  the file list came from, the excluded metadata, totals and the SHA-256 + byte
  length of every file.
- `<set>/plates/<kind>/<slug>/plate-<width>.avif|webp` — exactly the 1,536 image
  files referenced by `front/src/designs/atlas/lib/plate-index.json`, in the same
  `plates/...` layout the index uses.

The set id is **not** a digest of this subset. It is the render's content
address and is already baked into the index's `base` and every `files` path, so
recomputing it would invalidate the index. `build.mjs` verifies the set's own
per-file hashes instead, and refuses to run if the vendored tree and the index
disagree.

## What is excluded, and why

The source render holds 1,838 files (40,852,324 B); this tree holds the 1,536
it can actually serve (38,723,422 B / 36.93 MiB). Dropped:

- `plates/**/plate.json` (301 files) and the set-level `manifest.json` (1) — the
  302 JSON files. The front never reads them: every field it uses (`w`, `h`,
  `widths`, `files`, `h9`, `attribution`, `town`, `title`) is already in the
  bundled `plate-index.json`.
- No other format or size: the index references only `avif` and `webp` at widths
  `2560/1600/1024` (coast) and `1600/1000/640` (towns and listings), so no
  unreferenced bytes are vendored.

45 of the 301 index entries are metadata-only town fallbacks with no `files`;
they stay in the index and need no bytes here.

## Generated package

`front/public/_front/atlas-plates/<set>/` is produced by `build.mjs` and stays
git-ignored by `front/.gitignore`. `astro build` runs the package `--ensure`
automatically (see `astro-integration.mjs`) and verifies the copied output, so
the plates ship as `/_front/atlas-plates/<set>/...` alongside the other
same-site front assets. Nothing under `front/vendor/` is copied into `dist/`
except through that generated package.

## Verification and regeneration

From `front/` (Node 22):

```bash
node scripts/atlas-plates/build.mjs --check    # read-only: pin + package bytes
node scripts/atlas-plates/build.mjs --ensure   # verify or regenerate package
node scripts/atlas-plates/build.mjs            # deterministic regenerate
```

`build.mjs` refuses to run if any file listed in `PIN.json` is missing, extra or
byte-mismatched, if the vendored set differs from the files the shipped index
references, or if the generated package/manifest differs from the deterministic
rebuild.
