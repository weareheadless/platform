/**
 * P06c runtime contract for the two material-production (06b) sheets consumed by the
 * sky/sea preview. P06d wires the derived P06b kit files as runtime entries; each entry
 * carries a desktop and a phone tier with the exact manifest hash/bytes so the loader can
 * sample real compressed textures and fall back procedurally when a texture is missing or
 * fails to decode. The preview still requests nothing unless `?atmosphere` is on.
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
			G: "surface normal Y, linear, 0..1 decodes to [-1, 1] with 0.5 = 0, +V up",
			B: "roughness / height-derived mask 0..1 linear (1 = rough/matte)",
			A: "height mask; reserved, must not add shore foam outside existing shallow lines",
		},
		colorSpace: "linear data (no sRGB decode, colorSpaceConversion 'none')",
		wrap: "repeat S and T (seamless tile)",
		worldPeriodMetresPerRepeat: { broad: 18.0, fine: 2.4, note: "matches 06b authored world scales and is sampled at both world-anchored scales with different travel headings; broad scale covers 12-25 m, fine 1-3 m" },
		gpuFormat: "RGBA8 packed data (desktop 1024^2 ~5.59 MB full mip incl. 4/3; phone 512^2 ~1.40 MB)",
		mipPolicy: "trilinear mipmaps generated on upload + explicit pixel-footprint attenuation per wave scale; anisotropy cap 8; no baked highlights, sun path, shore, foam, text or perspective",
		upload: "UNPACK_PREMULTIPLY_ALPHA_WEBGL false, UNPACK_FLIP_Y_WEBGL false; no double tone map (framebuffer byte/255)",
		hashes: {
			contentSha256: "d64286e08b7cfd1aaa87317fc5678119b90991bd724ad09c052caed49824b488",
			bytes: 3659272,
			decodedBytes: 5592405,
			mobileContentSha256: "1b7ff8664eedffa34b019fab4e831c5f5d5c760c25e308de68b38b07cb98d805",
			mobileBytes: 946042,
			mobileDecodedBytes: 1398101,
		},
		fallback: "procedural two-scale world-anchored directional wave field in skysea.mjs / sea-layer.mjs",
		wiring: "P06d wires the committed P06b sheet as a runtime asset (desktop/phone tier selected from the existing phone breakpoint). Null/missing/failed entries keep the procedural fallback without disabling the preview. No request is issued unless the opt-in ?atmosphere flag is on.",
	},
	sky: {
		id: "sky-cloud-density",
		family: "sky",
		runtimePathPattern: "/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp",
		sourcePathPattern: "front/public/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp",
		dimensions: { desktop: [2048, 512], phone: [1024, 256], desktopFile: "sky-cloud-density-2048x512.webp", phoneFile: "sky-cloud-density-1024x256.webp" },
		channels: {
			R: "cloud density 0..1 linear on black (sparse trade-wind cumulus, long clear gaps)",
			G_B_A: "replicated density; shader samples .r only",
		},
		colorSpace: "linear data (no sRGB decode, colorSpaceConversion 'none')",
		wrap: "S horizontal cylindrical repeat; T clamp",
		orientation:
			"image top row = zenith/high elevation, bottom row = horizon; P06b writes U=azimuth/360 (clockwise from north, U=0 north, wrap at 360°) and top=90°; P06c loader sets UNPACK_FLIP_Y_WEBGL true for this strip so texture T=0 is horizon and T=1 is zenith (equivalent to 06b t=(90-elevation)/90 without flip); S=0 is north, increasing clockwise/east",
		worldPeriod: "wrapped view azimuth/elevation: sample 1 at (S=u, T=elev/(pi/2)) with drift 0.0005 s^-1; slower second depth band at (S=u*0.5+0.37, T=v*0.5+0.22) with drift 0.00015 s^-1; contrast fades by view distance to a cloud layer at 2400 m, not by screen stripes",
		gpuFormat: "single-channel R8 preferred (desktop 2048x512 ~1.40 MB full mip at 1 B/px; phone 1024x256 ~0.35 MB); lossless WebP with R=G=B replicated density or RGBA8 decodes honestly; shader consumes R only",
		mipPolicy: "seam-safe trilinear mipmaps on upload; anisotropy cap 8; verify 360° seam continuity, no pole stretch or black band at max pitch; no baked sun, land, ocean or lettering",
		upload: "UNPACK_FLIP_Y_WEBGL true for this strip only, UNPACK_PREMULTIPLY_ALPHA_WEBGL false; framebuffer byte/255",
		hashes: {
			contentSha256: "ee257a41fafe69a10e424d1d27931b3ea58229d95b98c6ab8926cfd951f51c67",
			bytes: 263522,
			decodedBytes: 5592405,
			mobileContentSha256: "323f9d18fd2cf0f4cff2dee68c055dc408b4d2fb163bc4e1aab4962a4160e74e",
			mobileBytes: 96186,
			mobileDecodedBytes: 1398101,
		},
		fallback: "procedural wrapped periodic-noise sparse cloud field + slower second band + sun-facing edge light in skysea.mjs / sea-layer.mjs",
		wiring: "P06d wires the committed P06b strip as a runtime asset (desktop/phone tier selected from the existing phone breakpoint). Null/missing/failed entries keep the procedural fallback without disabling the preview. No request is issued unless the opt-in ?atmosphere flag is on.",
	},
};

const KIT_HASH = "bebe1761b8cd";
const KIT_ID = "atlas-world-kit-p06b-1";
const KIT_DIGEST = "bebe1761b8cd2567991bc49d2e18feae3045047d5630a6282ac1f1bc810c5d1f";

/** Real P06b kit tiers. `url`/width/height/bytes/sha256 mirror the desktop tier for compatibility. */
export const SKYSEA_ASSETS = {
	kitId: KIT_ID,
	kitDigest: KIT_DIGEST,
	kitHash: KIT_HASH,
	sea: {
		id: "sea-water-planes",
		kitHash: KIT_HASH,
		url: "/atlas-world/bebe1761b8cd/sea-water-planes-1024.webp",
		width: 1024,
		height: 1024,
		bytes: 3659272,
		sha256: "d64286e08b7cfd1aaa87317fc5678119b90991bd724ad09c052caed49824b488",
		decodedBytes: 5592405,
		desktop: { url: "/atlas-world/bebe1761b8cd/sea-water-planes-1024.webp", width: 1024, height: 1024, bytes: 3659272, sha256: "d64286e08b7cfd1aaa87317fc5678119b90991bd724ad09c052caed49824b488", decodedBytes: 5592405 },
		mobile: { url: "/atlas-world/bebe1761b8cd/sea-water-planes-512.webp", width: 512, height: 512, bytes: 946042, sha256: "1b7ff8664eedffa34b019fab4e831c5f5d5c760c25e308de68b38b07cb98d805", decodedBytes: 1398101 },
	},
	sky: {
		id: "sky-cloud-density",
		kitHash: KIT_HASH,
		url: "/atlas-world/bebe1761b8cd/sky-cloud-density-2048x512.webp",
		width: 2048,
		height: 512,
		bytes: 263522,
		sha256: "ee257a41fafe69a10e424d1d27931b3ea58229d95b98c6ab8926cfd951f51c67",
		decodedBytes: 5592405,
		desktop: { url: "/atlas-world/bebe1761b8cd/sky-cloud-density-2048x512.webp", width: 2048, height: 512, bytes: 263522, sha256: "ee257a41fafe69a10e424d1d27931b3ea58229d95b98c6ab8926cfd951f51c67", decodedBytes: 5592405 },
		mobile: { url: "/atlas-world/bebe1761b8cd/sky-cloud-density-1024x256.webp", width: 1024, height: 256, bytes: 96186, sha256: "323f9d18fd2cf0f4cff2dee68c055dc408b4d2fb163bc4e1aab4962a4160e74e", decodedBytes: 1398101 },
	},
};

/** Pick the concrete desktop or phone sheet tier for the P06c preview. */
export function selectSkySeaAssets(phone = false) {
	const pick = (entry) => {
		const tier = phone ? entry.mobile : entry.desktop;
		return { ...tier, tier: phone ? "mobile" : "desktop", kitHash: entry.kitHash };
	};
	return { sea: pick(SKYSEA_ASSETS.sea), sky: pick(SKYSEA_ASSETS.sky) };
}
