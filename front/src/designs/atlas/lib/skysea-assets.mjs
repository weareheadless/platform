/**
 * P06c runtime contract for the two material-production (06b) sheets consumed by the
 * sky/sea preview. Both entries are `null` until 06b produces and signs them; a null
 * entry makes the preview use its procedural fallback behind the same shader interface
 * and issues no network request. 06b fills `SKYSEA_ASSETS.sea` / `.sky` with the real
 * content-addressed URL and measured metadata; it must not change the channel/wrap/
 * colour-space contract below without updating this file and the P06c evidence README.
 */

export const SKYSEA_ASSET_CONTRACT = {
	schema: "atlas-world-focus/P06c/skysea-asset-contract/1",
	sea: {
		id: "sea-water-planes",
		family: "sea",
		runtimePathPattern: "/atlas-world/<kitHash>/sea-water-planes-{1024,512}.webp",
		sourcePathPattern: "front/public/atlas-world/<kitHash>/sea-water-planes-{1024,512}.webp",
		dimensions: { desktop: [1024, 1024], phone: [512, 512], desktopFile: "sea-water-planes-1024.webp", phoneFile: "sea-water-planes-512.webp" },
		channels: {
			R: "surface normal X, linear, 0..1 decodes to [-1, 1] with 0.5 = 0",
			G: "surface normal Y, linear, 0..1 decodes to [-1, 1] with 0.5 = 0",
			B: "roughness / height-derived mask 0..1 linear (1 = rough/matte)",
			A: "optional foam/height mask; reserved, must not add shore foam outside existing shallow lines",
		},
		colorSpace: "linear data (no sRGB decode, colorSpaceConversion 'none')",
		wrap: "repeat S and T (seamless tile)",
		worldPeriodMetresPerRepeat: { broad: 18.0, fine: 2.4, note: "matches 06b authored world scales and is sampled at both world-anchored scales with different travel headings; broad scale covers 12-25 m, fine 1-3 m" },
		gpuFormat: "RGBA8 packed data (desktop 1024^2 ~5.59 MB full mip incl. 4/3; phone 512^2 ~1.40 MB)",
		mipPolicy: "trilinear mipmaps generated on upload + explicit pixel-footprint attenuation per wave scale; no baked highlights, sun path, shore, foam, text or perspective",
		upload: "UNPACK_PREMULTIPLY_ALPHA_WEBGL false, UNPACK_FLIP_Y_WEBGL false; no double tone map (framebuffer byte/255)",
		hashes: { contentSha256: "TBD by 06b", bytes: "TBD by 06b", decodedBytes: "TBD by 06b" },
		fallback: "procedural two-scale world-anchored directional wave field in skysea.mjs / sea-layer.mjs",
		placeholder: "P06c does not author or wire this sheet; SKYSEA_ASSETS.sea stays null and the preview uses its procedural fallback. The concurrent P06b derived kit manifest records runtime-ready files under /atlas-world/<kitHash>/; wiring them into runtime is not performed by P06c.",
	},
	sky: {
		id: "sky-cloud-density",
		family: "sky",
		runtimePathPattern: "/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp",
		sourcePathPattern: "front/public/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp",
		dimensions: { desktop: [2048, 512], phone: [1024, 256], desktopFile: "sky-cloud-density-2048x512.webp", phoneFile: "sky-cloud-density-1024x256.webp" },
		channels: {
			R: "cloud density 0..1 linear on black (sparse trade-wind cumulus, long clear gaps)",
			G_B_A: "zero/unused; single-channel R8 preferred, RGBA8 acceptable (shader samples .r)",
		},
		colorSpace: "linear data (no sRGB decode, colorSpaceConversion 'none')",
		wrap: "S horizontal cylindrical repeat; T clamp",
		orientation:
			"image top row = zenith/high elevation, bottom row = horizon; P06b writes U=azimuth/360 (clockwise from north, U=0 north, wrap at 360°) and top=90°; P06c loader sets UNPACK_FLIP_Y_WEBGL true for this strip so texture T=0 is horizon and T=1 is zenith (equivalent to 06b t=(90-elevation)/90 without flip); S=0 is north, increasing clockwise/east",
		worldPeriod: "wrapped view azimuth/elevation: sample 1 at (S=u, T=elev/(pi/2)) with drift 0.0005 s^-1; slower second depth band at (S=u*0.5+0.37, T=v*0.5+0.22) with drift 0.00015 s^-1; contrast fades by view distance to a cloud layer at 2400 m, not by screen stripes",
		gpuFormat: "single-channel R8 preferred (desktop 2048x512 ~1.40 MB full mip at 1 B/px; phone 1024x256 ~0.35 MB); lossless WebP with R=G=B replicated density or RGBA8 decodes honestly; shader consumes R only",
		mipPolicy: "seam-safe trilinear mipmaps on upload; verify 360° seam continuity, no pole stretch or black band at max pitch; no baked sun, land, ocean or lettering",
		upload: "UNPACK_FLIP_Y_WEBGL true for this strip only, UNPACK_PREMULTIPLY_ALPHA_WEBGL false; framebuffer byte/255",
		hashes: { contentSha256: "TBD by 06b", bytes: "TBD by 06b", decodedBytes: "TBD by 06b" },
		fallback: "procedural wrapped periodic-noise sparse cloud field + slower second band + sun-facing edge light in skysea.mjs / sea-layer.mjs",
		placeholder: "P06c does not author or wire this sheet; SKYSEA_ASSETS.sea stays null and the preview uses its procedural fallback. The concurrent P06b derived kit manifest records runtime-ready files under /atlas-world/<kitHash>/; wiring them into runtime is not performed by P06c.",
	},
};

/**
 * Filled by 06b only. Shape per entry:
 * `{ url, width, height, bytes, sha256, kitHash? }`. Keep null until the real sheet exists.
 */
export const SKYSEA_ASSETS = {
	sea: null,
	sky: null,
};
