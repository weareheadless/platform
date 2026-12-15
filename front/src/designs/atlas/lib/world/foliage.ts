/**
 * P06d pure foliage + wind helpers (CPU only, deterministic, no DOM/GL/requests).
 *
 * The tree archive stays the coefficient source: tile-local x/y, height/radius decimetres and
 * the stable per-record seed. These helpers turn that record into a deterministic family, atlas
 * cell and irregular variation (never camera- or zoom-dependent), and define the shared wind
 * phase used by the native cutout shader. The same function feeds the tests and the shader's
 * uniforms/attribute derivation.
 */
import { parseWorldFlag } from "../skysea.mjs";

export type WorldMode = "architecture" | "foliage" | "both";
export { parseWorldFlag };

export const FOLIAGE_FAMILIES = {
	broadleafCells: [0, 1, 2, 3, 5] as const,
	palmCells: [4, 6, 7] as const,
	understoryHeightM: 5.5,
	palmMinHeightM: 6.0,
} as const;

export function architectureEnabled(mode: string | null | undefined): boolean {
	return mode === "architecture" || mode === "both";
}

export function foliageEnabled(mode: string | null | undefined): boolean {
	return mode === "foliage" || mode === "both";
}

function hash32(str: string): number {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < str.length; i += 1) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507) >>> 0;
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909) >>> 0;
	h ^= h >>> 16;
	return h >>> 0;
}

const unitFrom = (h: number, shift: number) => (((h >>> shift) & 0xffff) + 0.5) / 65536;

export type TreeArchiveRecord = {
	tileKey: string;
	recordIndex: number;
	x: number;
	y: number;
	heightDm: number;
	radiusDm: number;
	seed: number;
};

export type TreeVariation = {
	family: "broadleaf" | "palm";
	cell: number;
	understory: boolean;
	scale: number;
	azimuthRad: number;
	asymX: number;
	asymY: number;
	tint: [number, number, number];
	phaseOffsetRad: number;
	palmFronds: number;
	hash: number;
};

/**
 * Deterministic family + silhouette variation from the canonical archive record and kit family.
 * Adjacent records differ; the same record is identical across reloads, locales and cameras.
 */
export function treeVariationFor(record: TreeArchiveRecord): TreeVariation {
	const h = hash32(`${record.tileKey}|${record.recordIndex}|${record.x}|${record.y}|${record.seed}|p06b-canopy-1`);
	const heightM = record.heightDm * 0.1;
	const palm = heightM >= FOLIAGE_FAMILIES.palmMinHeightM && h % 100 < 22;
	const family = palm ? "palm" : "broadleaf";
	const cells = palm ? FOLIAGE_FAMILIES.palmCells : FOLIAGE_FAMILIES.broadleafCells;
	const cell = cells[(h >>> 8) % cells.length];
	const understory = !palm && heightM < FOLIAGE_FAMILIES.understoryHeightM;
	const scale = understory ? 0.70 + 0.16 * unitFrom(h, 4) : 0.88 + 0.24 * unitFrom(h, 4);
	const azimuthRad = unitFrom(h, 12) * Math.PI * 2;
	const asymX = 0.82 + 0.36 * unitFrom(h, 20);
	const asymY = 0.82 + 0.36 * unitFrom(h, 2);
	const tint: [number, number, number] = [
		0.88 + 0.20 * unitFrom(h, 6),
		0.90 + 0.18 * unitFrom(h, 14),
		0.84 + 0.18 * unitFrom(h, 22),
	];
	const phaseOffsetRad = unitFrom(h, 10) * Math.PI * 2;
	const palmFronds = palm ? 6 + (h % 3) : 0;
	return { family, cell, understory, scale, azimuthRad, asymX, asymY, tint, phaseOffsetRad, palmFronds, hash: h };
}

/** Pick the atlas cell for a record; the instance buffer stores it in the archive pad byte. */
export function foliageCellFor(record: TreeArchiveRecord): number {
	return treeVariationFor(record).cell;
}

/**
 * Shared spatial wind field + per-crown offset. `eastM`/`northM` are world metres of the root,
 * so a stand moves in coherent patches; `phaseOffsetRad` offsets one crown without changing the
 * field. Calls use the ambient clock's seconds, which is 0/frozen when motion is disabled.
 */
export function windSample(timeSec: number, eastM: number, northM: number, phaseOffsetRad = 0): { gust: number; rustle: number; wind: number } {
	const gust = Math.sin(timeSec * 0.55 + eastM * 0.011 + northM * 0.006);
	const rustle = Math.sin(timeSec * 1.9 + eastM * 0.05 - northM * 0.03 + phaseOffsetRad);
	return { gust, rustle, wind: 0.62 * gust + 0.38 * rustle };
}

/** Tip displacement in metres: bases/trunks stay rooted, tips carry the wind. */
export function windDisplacement(
	timeSec: number,
	eastM: number,
	northM: number,
	heightM: number,
	phaseOffsetRad: number,
	bend: number,
	family: "broadleaf" | "palm" = "broadleaf",
): [number, number, number] {
	const b = Math.min(1, Math.max(0, bend));
	if (b <= 0) return [0, 0, 0];
	const { wind } = windSample(timeSec, eastM, northM, phaseOffsetRad);
	const factor = Math.min(1.35, Math.max(0.55, heightM / 15)) * (family === "palm" ? 1.15 : 1);
	const dx = wind * 0.105 * heightM * factor * b;
	const dz = -Math.abs(wind) * 0.012 * heightM * factor * b;
	return [dx, 0, dz];
}

/**
 * Freeze/resume accumulator for motion: disabled adds no phase (same value returned), and when
 * re-enabled advances from that same phase (no jump). The browser uses the existing ambient
 * driver's accumulated seconds; this pure function is the tested contract.
 */
export function advanceMotionPhase(currentSec: number, dtSec: number, motionEnabled: boolean): number {
	if (!motionEnabled) return currentSec;
	const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
	return currentSec + dt;
}
