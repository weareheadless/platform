/**
 * P07c named shared-world B enhancements (pure CPU, deterministic, no THREE/DOM).
 *
 * The B preview starts from draw parity (all enhancements off) and each named enhancement
 * can be toggled independently for ablation evidence. The preview door remains `?world=shared|three`;
 * `?worldEnh=...` only selects which B enhancements are built/enabled (absent/empty = all on,
 * `none` = parity only, comma list = named subset; unknown tokens are ignored/off).
 */
export const WORLD_ENHANCEMENT_IDS = ["recesses", "roofscape", "foliage", "materials", "lighting"] as const;
export type WorldEnhancementId = (typeof WORLD_ENHANCEMENT_IDS)[number];
export type WorldEnhancements = Record<WorldEnhancementId, boolean>;

export const WORLD_ENHANCEMENT_INFO: Record<WorldEnhancementId, { label: string; aCanReproduce: string; note: string }> = {
	recesses: {
		label: "Recess depth: shared-mesh openings + sill/lintel trim + cavity relief",
		aCanReproduce: "partial: A draws the shared P06a recess/interior-shadow mesh and P06b contact shade; it does not draw the derived sill/lintel trim or cavity relief",
		note: "Uses P06a openings/interior-shadow/slab/parapet groups from the fixture; no hardcoded building geometry.",
	},
	roofscape: {
		label: "Roofscape: instanced detailed tank/vent/pergola props + roof deck/parapet relief",
		aCanReproduce: "no: A merges roof props as unit cubes into the roof sheet and has no detailed instanced prop templates",
		note: "Shapes and kinds come from P06a instance metadata (tank/vent/shade); neutral P06b roof ramp only, no pools/amenities.",
	},
	foliage: {
		label: "Foliage: instanced irregular crown clusters, palm fronds, trunks and contact shade",
		aCanReproduce: "partial: A has its own instanced 7-card/7-frond templates and contact discs; B adds richer multi-tier clusters, more fronds and per-card variation",
		note: "Driven by real tree-archive records and the generated canopy cutout atlas; wind phase is the existing ambient clock (frozen when motion is off).",
	},
	materials: {
		label: "Materials: world-metre UV/anisotropy + non-repeating weathering and wall damp variation",
		aCanReproduce: "no: A uses the fixed P06b UV/light shader without the added weathering variation",
		note: "Reuses only P06b textures; weathering is non-periodic world-space noise, not screen-space or repeated stains.",
	},
	lighting: {
		label: "Lighting: analytic sun shadowing + sky fill matching the existing clock/R9 night rules",
		aCanReproduce: "no: A has direct sun + sky fill only, without building-shadow rays",
		note: "No shadow render target/context: analytic ray/AABB sun visibility over the shared fixture features; day surfaces still hide at night.",
	},
};

export function allWorldEnhancements(on = true): WorldEnhancements {
	return Object.fromEntries(WORLD_ENHANCEMENT_IDS.map((id) => [id, Boolean(on)])) as WorldEnhancements;
}

export function parseWorldEnhancements(search: string | URLSearchParams | null | undefined): WorldEnhancements {
	const params = typeof search === "string" ? new URLSearchParams(search) : search;
	let raw: string | null = null;
	try {
		raw = params && typeof (params as any).get === "function" ? (params as URLSearchParams).get("worldEnh") : null;
	} catch {
		raw = null;
	}
	if (raw === null || raw === undefined || raw.trim() === "") return allWorldEnhancements(true);
	const tokens = String(raw).split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
	if (!tokens.length) return allWorldEnhancements(false);
	if (tokens.includes("none")) return allWorldEnhancements(false);
	if (tokens.includes("all")) return allWorldEnhancements(true);
	const out = allWorldEnhancements(false);
	for (const t of tokens) if ((WORLD_ENHANCEMENT_IDS as readonly string[]).includes(t)) out[t as WorldEnhancementId] = true;
	return out;
}

export function enhancementListString(config: WorldEnhancements): string {
	const on = WORLD_ENHANCEMENT_IDS.filter((id) => config[id]);
	return on.length === WORLD_ENHANCEMENT_IDS.length ? "all" : on.length ? on.join(",") : "none";
}

export function isWorldEnhancementId(value: unknown): value is WorldEnhancementId {
	return typeof value === "string" && (WORLD_ENHANCEMENT_IDS as readonly string[]).includes(value);
}
