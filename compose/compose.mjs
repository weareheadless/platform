#!/usr/bin/env node
/**
 * Compose the engine build (site/dist) and a front build (front/dist) into one Worker build
 * (compose/dist) that release.mjs can store. Module files are copied byte for byte.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
const engine = join(root, "site/dist"), front = process.env.FRONT_DIST ?? join(root, "front/dist"), out = join(root, "compose/dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "server"), { recursive: true });
const skip = (src) => !src.endsWith(".map");
cpSync(join(engine, "server"), join(out, "server/engine"), { recursive: true, filter: skip });
cpSync(join(front, "server"), join(out, "server/front"), { recursive: true, filter: skip });
cpSync(join(engine, "client"), join(out, "client"), { recursive: true });
try { cpSync(join(front, "client/_front"), join(out, "client/_front"), { recursive: true }); } catch {}
cpSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), join(out, "server/main.mjs"));
cpSync(fileURLToPath(new URL("./staged.mjs", import.meta.url)), join(out, "server/staged.mjs"));
cpSync(fileURLToPath(new URL("./withdrawn-gate.mjs", import.meta.url)), join(out, "server/withdrawn-gate.mjs"));
const wrangler = JSON.parse(readFileSync(join(engine, "server/wrangler.json"), "utf8"));
wrangler.main = "main.mjs";
writeFileSync(join(out, "server/wrangler.json"), JSON.stringify(wrangler));
// Front fingerprint: the bytes an engine release must carry unchanged.
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const h = createHash("sha256");
const frontAssets = (() => { try { return walk(join(out, "client/_front")); } catch { return []; } })();
for (const f of [...walk(join(out, "server/front")), ...frontAssets].sort()) h.update(f.slice(out.length)).update(readFileSync(f));
console.log(`composed: front ${h.digest("hex").slice(0, 12)}`);
