import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../../", import.meta.url);
const publicDir = new URL("../public/", import.meta.url);
await mkdir(new URL("brand/", publicDir), { recursive: true });
for (const name of ["brand-mark-frame.png", "brand-mark-figure.png"]) {
  await copyFile(new URL(`front/src/designs/studio/assets/${name}`, root), new URL(`brand/${name}`, publicDir));
}
// Reuse the front site's source without forcing its Astro compiler settings into Next.
await build({
  entryPoints: [fileURLToPath(new URL("front/src/designs/studio/islands/egg.ts", root))],
  outfile: fileURLToPath(new URL("studio-character.js", publicDir)),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  define: { "import.meta.env.DEV": "false" },
});
