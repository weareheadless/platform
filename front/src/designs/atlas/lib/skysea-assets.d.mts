/** Types for `skysea-assets.mjs`: the 06b sea/sky sheet contract and wired P06b tier entries. */
export interface SkySeaTierEntry {
	url: string;
	width: number;
	height: number;
	bytes: number;
	sha256: string;
	decodedBytes: number;
}
export interface SkySeaAssetEntry extends SkySeaTierEntry {
	id: string;
	kitHash: string;
	desktop: SkySeaTierEntry;
	mobile: SkySeaTierEntry;
}
export interface SkySeaSelectedEntry extends SkySeaTierEntry {
	tier: "desktop" | "mobile";
	kitHash: string;
}
export const SKYSEA_ASSET_CONTRACT: Record<string, any>;
export const SKYSEA_ASSETS: {
	kitId: string;
	kitDigest: string;
	kitHash: string;
	sea: SkySeaAssetEntry;
	sky: SkySeaAssetEntry;
};
export function selectSkySeaAssets(phone?: boolean): { sea: SkySeaSelectedEntry; sky: SkySeaSelectedEntry };
