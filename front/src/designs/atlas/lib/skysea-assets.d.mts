/** Types for `skysea-assets.mjs`: the 06b sea/sky sheet contract and placeholder entries. */
export const SKYSEA_ASSET_CONTRACT: Record<string, any>;
export const SKYSEA_ASSETS: {
	sea: { url: string; width: number; height: number; bytes: number; sha256: string; kitHash?: string } | null;
	sky: { url: string; width: number; height: number; bytes: number; sha256: string; kitHash?: string } | null;
};
