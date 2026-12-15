(function () {
	const CFG = window.__P06B_CONFIG__;
	const W = CFG.canvas.width, H = CFG.canvas.height;
	const E = CFG.entries;
	const SCENES = CFG.scenes;
	const SLOPE_POSE = CFG.slopePose;
	const canvas = document.getElementById("gl");
	const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true, depth: true });
	const diag = { errors: [], context: !!gl, renderer: "", anisotropyCap: 8 };
	const fail = (m) => diag.errors.push(String(m));
	if (!gl) { window.__matPreview = { ready: Promise.resolve({ ok: false, errors: ["no webgl2"] }) }; return; }
	const dbg = gl.getExtension("WEBGL_debug_renderer_info");
	if (dbg) diag.renderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
	const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic");
	const maxAniso = anisoExt ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;
	const anisoCap = Math.min(8, maxAniso);

	function compile(type, src) {
		const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
		return s;
	}
	function program(vs, fs) {
		const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
		return p;
	}
	const mat4Perspective = (fovY, aspect, near, far) => { const f = 1 / Math.tan(fovY / 2); return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]); };
	function mat4LookAt(eye, target, up) {
		const z = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]; const zl = Math.hypot(z[0], z[1], z[2]); z[0] /= zl; z[1] /= zl; z[2] /= zl;
		const x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]]; const xl = Math.hypot(x[0], x[1], x[2]); x[0] /= xl; x[1] /= xl; x[2] /= xl;
		const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
		const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
		return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
	}
	function mat4Mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
	function cameraPose(pose, aspect) {
		const az = pose.azimuthDeg * Math.PI / 180, el = pose.elevationDeg * Math.PI / 180;
		const hd = pose.distanceM * Math.cos(el), vd = pose.distanceM * Math.sin(el);
		const t = pose.targetENU; const eye = [t[0] + Math.cos(az) * hd, t[1] + Math.sin(az) * hd, t[2] + vd];
		const eyeG = [eye[0], eye[2], -eye[1]], tG = [t[0], t[2], -t[1]];
		return { vp: mat4Mul(mat4Perspective(pose.fovDeg * Math.PI / 180, aspect, 0.3, 2000), mat4LookAt(eyeG, tG, [0, 1, 0])), eyeENU: eye, targetENU: t };
	}

	const COMMON_FS_SRGB = `
vec3 srgbToLinear(vec3 c){return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(vec3(0.04045), c));}
float linearToSrgb1(float x){x=clamp(x,0.0,1.0);return x<=0.0031308?x*12.92:1.055*pow(x,1.0/2.4)-0.055;}
vec3 linearToSrgb(vec3 c){return vec3(linearToSrgb1(c.r),linearToSrgb1(c.g),linearToSrgb1(c.b));}
`;
	const vertWorld = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_uv;
uniform mat4 u_vp;
out vec3 v_nrm; out vec3 v_posENU; out vec2 v_uv;
void main(){
 gl_Position=u_vp*vec4(a_pos.x,a_pos.z,-a_pos.y,1.0);
 v_nrm=a_nrm;
 v_posENU=a_pos; v_uv=a_uv;
}`;
	const fragWorld = `#version 300 es
precision highp float;
in vec3 v_nrm; in vec3 v_posENU; in vec2 v_uv;
uniform sampler2D u_albedo; uniform sampler2D u_mask;
uniform vec4 u_rect; uniform vec2 u_period; uniform vec2 u_offset;
uniform float u_flipV; uniform int u_uvMode; uniform int u_maskMode; uniform int u_hasMask;
uniform int u_debug; uniform vec3 u_idColor; uniform vec3 u_camPosENU;
uniform vec3 u_lightDir; uniform vec3 u_sunColor; uniform vec3 u_skyColor; uniform float u_sunIntensity;
uniform float u_skyFill; uniform float u_contactSun; uniform float u_contactSky; uniform float u_opacity;
uniform float u_roughness; uniform float u_hiStrength; uniform float u_hiShininess; uniform float u_roughFloor;
out vec4 outColor;
${COMMON_FS_SRGB}
void main(){
 if(u_debug==2){ outColor=vec4(u_idColor,1.0); return; }
 float fu,fv;
 if(u_uvMode==1){ fu=fract(v_uv.x); fv=fract(v_uv.y); }
 else { fu=fract((v_uv.x+u_offset.x*u_period.x)/u_period.x); fv=fract((v_uv.y+u_offset.y*u_period.y)/u_period.y); if(u_flipV>0.5) fv=1.0-fv; }
 vec2 auv=vec2(mix(u_rect.x,u_rect.z,fu), mix(u_rect.y,u_rect.w,fv));
 vec3 albedoLin=srgbToLinear(texture(u_albedo,auv).rgb);
 if(u_debug==1){ outColor=vec4(linearToSrgb(albedoLin),1.0); return; }
 float sunOcc=1.0, skyOcc=1.0;
 if(u_maskMode==1 && u_hasMask==1){ float om=texture(u_mask,auv).r; sunOcc=1.0-om*(1.0-u_contactSun); skyOcc=1.0-om*(1.0-u_contactSky); }
 else if(u_maskMode==2){ sunOcc=u_contactSun; skyOcc=u_contactSky; }
 vec3 n=normalize(v_nrm);
 float nl=max(dot(n,u_lightDir),0.0);
 float hemi=0.5+0.5*n.z;
 float skyTerm=u_skyFill*hemi*(1.0-0.34+0.34*hemi);
 skyTerm=max(skyTerm,0.02);
 vec3 v=normalize(u_camPosENU-v_posENU);
 vec3 h=normalize(u_lightDir+v);
 float ndh=max(dot(n,h),0.0);
 float shin=max(4.0,u_hiShininess/max(u_roughFloor,u_roughness));
 float spec=u_hiStrength*pow(ndh,shin)*u_sunIntensity*nl;
 vec3 col=albedoLin*(u_sunColor*(u_sunIntensity*nl*sunOcc)+u_skyColor*(skyTerm*skyOcc))+u_sunColor*spec;
 outColor=vec4(linearToSrgb(col),u_opacity);
}`;
	const vertProp = `#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm; in vec2 a_uv;
in vec4 a_m0; in vec4 a_m1; in vec4 a_m2; in vec4 a_m3;
uniform mat4 u_vp;
out vec3 v_nrm; out vec3 v_posENU; out vec2 v_uv;
void main(){
 mat4 m=mat4(a_m0,a_m1,a_m2,a_m3);
 vec4 enu=m*vec4(a_pos,1.0);
 vec3 sx=vec3(length(m[0].xyz),length(m[1].xyz),length(m[2].xyz));
 vec3 nenu=normalize(mat3(m)*vec3(a_nrm.x/sx.x,a_nrm.y/sx.y,a_nrm.z/sx.z));
 gl_Position=u_vp*vec4(enu.x,enu.z,-enu.y,1.0);
 v_nrm=nenu; v_posENU=enu.xyz; v_uv=a_uv;
}`;
	const vertFull = `#version 300 es
precision highp float;
out vec2 vUv;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); vUv=p; gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
	const fragBg = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 u_top; uniform vec3 u_bottom;
out vec4 outColor;
${COMMON_FS_SRGB}
void main(){ vec3 c=mix(u_bottom,u_top,clamp(vUv.y,0.0,1.0)); outColor=vec4(linearToSrgb(c),1.0); }`;
	const vertFlat = `#version 300 es
precision highp float;
uniform vec4 u_rect;
void main(){
 float x=(gl_VertexID==1||gl_VertexID==4||gl_VertexID==3)?1.0:0.0;
 float y=(gl_VertexID==2||gl_VertexID==4||gl_VertexID==5)?1.0:0.0;
 gl_Position=vec4(mix(u_rect.xy,u_rect.zw,vec2(x,y)),0.0,1.0);
}`;
	const fragFlat = `#version 300 es
precision highp float;
uniform vec3 u_colorLinear;
out vec4 outColor;
${COMMON_FS_SRGB}
void main(){ outColor=vec4(linearToSrgb(u_colorLinear),1.0); }`;
	const vertSheet = vertFull;
	const fragSheet = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D u_tex; uniform int u_mode; uniform vec4 u_rect; uniform vec4 u_rect2;
uniform float u_repeatU; uniform int u_checkerAlpha;
out vec4 outColor;
${COMMON_FS_SRGB}
float decodeN(float b){return b*2.0-1.0;}
void main(){
 vec2 topUv=vec2(vUv.x,1.0-vUv.y);
 vec3 col=vec3(0.0); float alpha=1.0;
 if(u_mode==0){
  vec4 s=texture(u_tex,topUv);
  vec3 lin=srgbToLinear(s.rgb);
  if(u_checkerAlpha==1){
   vec2 cell=floor(gl_FragCoord.xy/16.0); float ck=mod(cell.x+cell.y,2.0);
   vec3 bg=mix(vec3(0.09),vec3(0.22),ck);
   col=mix(bg,lin,s.a); alpha=1.0;
  } else { col=lin; }
 }
 else if(u_mode==1 || u_mode==2){
  float tiles=3.0; vec2 loc=topUv*tiles; vec2 f=fract(loc);
  vec2 auv=vec2(mix(u_rect.x,u_rect.z,f.x),mix(u_rect.y,u_rect.w,f.y));
  vec4 s=texture(u_tex,auv); col=srgbToLinear(s.rgb);
 }
 else if(u_mode==3){
  float d=texture(u_tex,vec2(topUv.x*u_repeatU,topUv.y)).r;
  vec3 low=vec3(0.14,0.27,0.52), high=vec3(0.96,0.96,0.94);
  col=mix(low,high,clamp(pow(d,0.85)*1.5,0.0,1.0));
 }
 else if(u_mode==4){
  vec2 loc=topUv*3.0; vec2 f=fract(loc);
  vec4 s=texture(u_tex,f);
  float nx=decodeN(s.r), ny=decodeN(s.g), rough=s.b;
  vec3 N=normalize(vec3(nx,ny,sqrt(max(0.05,1.0-nx*nx-ny*ny))));
  vec3 L=normalize(vec3(0.35,-0.35,0.85));
  float ndl=max(dot(N,L),0.0);
  vec3 deep=vec3(0.03,0.16,0.24), lit=vec3(0.35,0.60,0.68);
  col=mix(deep,lit,0.35+0.65*ndl)*(1.0-0.25*rough);
 }
 else if(u_mode==5){ col=srgbToLinear(texture(u_tex,topUv).rgb); }
 else if(u_mode==6){
  vec2 loc=vec2(vUv.x<0.5? vUv.x*2.0 : (vUv.x-0.5)*2.0, fract((1.0-vUv.y)*8.0));
  vec4 r=vUv.x<0.5?u_rect:u_rect2;
  vec2 auv=vec2(mix(r.x,r.z,loc.x),mix(r.y,r.w,loc.y));
  col=srgbToLinear(texture(u_tex,auv).rgb);
 }
 outColor=vec4(linearToSrgb(col),alpha);
}`;
	const vertSample = `#version 300 es
precision highp float;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
	const fragSample = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_uv; uniform float u_lod;
out vec4 outColor;
void main(){ outColor=textureLod(u_tex,u_uv,u_lod); }`;

	let progWorld, progProp, progBg, progFlat, progSheet, progSample;
	try {
		progWorld = program(vertWorld, fragWorld);
		progProp = program(vertProp, fragWorld);
		progBg = program(vertFull, fragBg);
		progFlat = program(vertFlat, fragFlat);
		progSheet = program(vertSheet, fragSheet);
		progSample = program(vertFull, fragSample);
	} catch (e) {
		fail("shader: " + e.message);
		window.__matPreview = { ready: Promise.resolve({ ok: false, errors: diag.errors }) };
		return;
	}
	function uniformMap(prog) {
		const names = ["u_vp", "u_albedo", "u_mask", "u_rect", "u_period", "u_offset", "u_flipV", "u_uvMode", "u_maskMode", "u_hasMask", "u_debug", "u_idColor", "u_camPosENU", "u_lightDir", "u_sunColor", "u_skyColor", "u_sunIntensity", "u_skyFill", "u_contactSun", "u_contactSky", "u_opacity", "u_roughness", "u_hiStrength", "u_hiShininess", "u_roughFloor"];
		const out = {}; for (const n of names) out[n] = gl.getUniformLocation(prog, n); return out;
	}
	const UW = uniformMap(progWorld);
	const UP = uniformMap(progProp);

	// ---------- textures ----------
	const TEX = {};
	async function loadImage(url) { const img = new Image(); img.crossOrigin = "anonymous"; img.src = url; await img.decode(); return img; }
	const IMG_CACHE = new Map();
	async function imageDataFor(url) {
		if (IMG_CACHE.has(url)) return IMG_CACHE.get(url);
		const img = await loadImage(url);
		const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
		const ctx = c.getContext("2d", { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
		const d = ctx.getImageData(0, 0, c.width, c.height);
		const out = { data: d.data, width: c.width, height: c.height };
		IMG_CACHE.set(url, out); return out;
	}
	async function makeTexture(records, opts) {
		opts = opts || {};
		const wrapS = opts.wrapS ?? gl.CLAMP_TO_EDGE, wrapT = opts.wrapT ?? gl.CLAMP_TO_EDGE;
		const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
		if (opts.explicitMips) {
			for (let lvl = 0; lvl < records.length; lvl++) {
				const img = await loadImage(records[lvl].url);
				gl.texImage2D(gl.TEXTURE_2D, lvl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
			}
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, records.length - 1);
		} else {
			const img = await loadImage(records[0].url);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
			gl.generateMipmap(gl.TEXTURE_2D);
		}
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		if (anisoExt) gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, anisoCap);
		return { tex, records };
	}
	async function initTextures() {
		const fac = E["facade-modular"], roof = E["roofscape-modular"], can = E["canopy-cutout"], sea = E["sea-water-planes"], sky = E["sky-cloud-density"];
		TEX.facadeAlbedo = await makeTexture(fac.files.albedo.desktop, { explicitMips: true });
		TEX.facadeMask = await makeTexture(fac.files.mask.desktop, { explicitMips: true });
		TEX.roofAlbedo = await makeTexture(roof.files.albedo.desktop, { explicitMips: true });
		TEX.canopy = await makeTexture(can.files.albedoAlpha.desktop, { explicitMips: true });
		TEX.sea = await makeTexture(sea.files.desktop, { wrapS: gl.REPEAT, wrapT: gl.REPEAT, explicitMips: false });
		TEX.sky = await makeTexture(sky.files.desktop, { wrapS: gl.REPEAT, wrapT: gl.CLAMP_TO_EDGE, explicitMips: false });
		if (AtlasWorld.KIT.hash12 !== CFG.kit.hash12 || AtlasWorld.KIT.digest !== CFG.kit.digest) fail("browser kit identity mismatch");
	}

	// ---------- mesh scenes ----------
	const MAT_NAMES = ["wall", "slab-edge", "interior-shadow", "roof-cap", "parapet", "roof-prop"];
	const MAT_ID = { wall: 0, "slab-edge": 1, "interior-shadow": 2, "roof-cap": 3, parapet: 4, "roof-prop": 5 };
	const MAT_ID_COLORS = [[255, 40, 40], [255, 150, 30], [170, 70, 255], [40, 230, 80], [40, 220, 230], [250, 235, 40]];
	const MAT_ROUGH = { wall: 0.70, "slab-edge": 0.75, "interior-shadow": 0.90, "roof-cap": 0.65, parapet: 0.68, "roof-prop": 0.70 };
	function buildUnitCube() {
		const p = [], n = [], u = [];
		function quad(a, b, c, d, nx, ny, nz, uvs) {
			const pts = [a, b, c, a, c, d], uu = [uvs[0], uvs[1], uvs[2], uvs[0], uvs[2], uvs[3]];
			for (let i = 0; i < 6; i++) { p.push(pts[i][0], pts[i][1], pts[i][2]); n.push(nx, ny, nz); u.push(uu[i][0], uu[i][1]); }
		}
		const z0 = 0, z1 = 1;
		quad([0, 0, z0], [1, 0, z0], [1, 1, z0], [0, 1, z0], 0, 0, -1, [[0, 0], [1, 0], [1, 1], [0, 1]]);
		quad([0, 0, z1], [0, 1, z1], [1, 1, z1], [1, 0, z1], 0, 0, 1, [[0, 0], [0, 1], [1, 1], [1, 0]]);
		quad([0, 0, z0], [0, 0, z1], [0, 1, z1], [0, 1, z0], -1, 0, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
		quad([1, 0, z0], [1, 1, z0], [1, 1, z1], [1, 0, z1], 1, 0, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
		quad([0, 0, z0], [1, 0, z0], [1, 0, z1], [0, 0, z1], 0, -1, 0, [[0, 0], [1, 0], [1, 1], [0, 1]]);
		quad([0, 1, z0], [0, 1, z1], [1, 1, z1], [1, 1, z0], 0, 1, 0, [[0, 0], [0, 1], [1, 1], [1, 0]]);
		return { pos: new Float32Array(p), nrm: new Float32Array(n), uv: new Float32Array(u) };
	}
	function makeSceneFromMesh(m, key) {
		const featMeta = new Map(m.features.map((f) => [f.canonicalId, f]));
		const posBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); gl.bufferData(gl.ARRAY_BUFFER, m.positionsENU, gl.STATIC_DRAW);
		const nrmBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nrmBuf); gl.bufferData(gl.ARRAY_BUFFER, m.normalsENU, gl.STATIC_DRAW);
		const uvBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf); gl.bufferData(gl.ARRAY_BUFFER, m.uv, gl.STATIC_DRAW);
		const idxBuf = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
		const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); const ap = gl.getAttribLocation(progWorld, "a_pos"); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 3, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ARRAY_BUFFER, nrmBuf); const an = gl.getAttribLocation(progWorld, "a_nrm"); gl.enableVertexAttribArray(an); gl.vertexAttribPointer(an, 3, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf); const au = gl.getAttribLocation(progWorld, "a_uv"); gl.enableVertexAttribArray(au); gl.vertexAttribPointer(au, 2, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf); gl.bindVertexArray(null);
		const groups = m.groups.map((g) => {
			const f = featMeta.get(g.feature);
			const plan = AtlasWorld.planMaterial(g.material, f.seed, f.openingMode || "recessed");
			let maskMode = 0;
			if (g.material === "wall") maskMode = (f.openingMode === "material-only") ? 1 : 0;
			else if (g.material === "interior-shadow") maskMode = 2;
			return { firstIndex: g.firstIndex, count: g.count, material: g.material, feature: g.feature, plan, maskMode, idByte: MAT_ID_COLORS[MAT_NAMES.indexOf(g.material)] };
		});
		let inst = null;
		if (m.instances && m.instances.length) {
			const g = m.instances[0]; const cubes = buildUnitCube();
			const cPos = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cPos); gl.bufferData(gl.ARRAY_BUFFER, cubes.pos, gl.STATIC_DRAW);
			const cNrm = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cNrm); gl.bufferData(gl.ARRAY_BUFFER, cubes.nrm, gl.STATIC_DRAW);
			const cUv = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cUv); gl.bufferData(gl.ARRAY_BUFFER, cubes.uv, gl.STATIC_DRAW);
			const tBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, tBuf); gl.bufferData(gl.ARRAY_BUFFER, g.transforms, gl.STATIC_DRAW);
			const iva = gl.createVertexArray(); gl.bindVertexArray(iva);
			gl.bindBuffer(gl.ARRAY_BUFFER, cPos); const ip = gl.getAttribLocation(progProp, "a_pos"); gl.enableVertexAttribArray(ip); gl.vertexAttribPointer(ip, 3, gl.FLOAT, false, 0, 0);
			gl.bindBuffer(gl.ARRAY_BUFFER, cNrm); const inr = gl.getAttribLocation(progProp, "a_nrm"); gl.enableVertexAttribArray(inr); gl.vertexAttribPointer(inr, 3, gl.FLOAT, false, 0, 0);
			gl.bindBuffer(gl.ARRAY_BUFFER, cUv); const iu = gl.getAttribLocation(progProp, "a_uv"); gl.enableVertexAttribArray(iu); gl.vertexAttribPointer(iu, 2, gl.FLOAT, false, 0, 0);
			gl.bindBuffer(gl.ARRAY_BUFFER, tBuf);
			for (let c = 0; c < 4; c++) { const l = gl.getAttribLocation(progProp, "a_m" + c); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 64, c * 16); gl.vertexAttribDivisor(l, 1); }
			gl.bindVertexArray(null);
			const im = m.instanceMeta || [];
			let featSeed = 0;
			if (im.length) { const f = featMeta.get(im[0].feature) || m.features[0]; featSeed = f ? f.seed : 0; }
			inst = { n: g.seeds.length, vao: iva, plan: AtlasWorld.planMaterial("roof-prop", featSeed, "recessed") };
		}
		return { key, m, vaoWorld: vao, groups, inst };
	}
	const scenesBuilt = {};
	let CURRENT_VP = null;
	function bindWorldUniforms(prog, u, light, opacity, debug, idColor) {
		gl.useProgram(prog);
		gl.uniformMatrix4fv(u.u_vp, false, CURRENT_VP);
		gl.uniform3fv(u.u_camPosENU, light.camPosENU);
		gl.uniform3fv(u.u_lightDir, light.sunDirENU);
		gl.uniform3fv(u.u_sunColor, light.sunColorLinear);
		gl.uniform3fv(u.u_skyColor, light.skyColorLinear);
		gl.uniform1f(u.u_sunIntensity, light.sunIntensity);
		gl.uniform1f(u.u_skyFill, light.skyFill);
		gl.uniform1f(u.u_contactSun, light.contactShade.openingRimOcclusion);
		gl.uniform1f(u.u_contactSky, light.contactShade.recessInteriorAmbient);
		gl.uniform1f(u.u_opacity, opacity);
		gl.uniform1f(u.u_hiStrength, light.highlight.strength);
		gl.uniform1f(u.u_hiShininess, light.highlight.shininess);
		gl.uniform1f(u.u_roughFloor, light.highlight.roughnessFloor);
		gl.uniform1i(u.u_debug, debug);
		gl.uniform3fv(u.u_idColor, idColor || [0, 0, 0]);
	}
	function drawBackground(light, scale) {
		gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
		gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
		gl.useProgram(progBg);
		const top = gl.getUniformLocation(progBg, "u_top");
		const bot = gl.getUniformLocation(progBg, "u_bottom");
		gl.uniform3fv(top, light.skyColorLinear.map((v) => v * scale));
		gl.uniform3fv(bot, light.skyColorLinear.map((v) => v * scale * 0.55));
		gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3);
	}
	function drawSceneBody(scene, light, envLight, opacity, debug) {
		let draws = 0, tris = 0;
		gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
		gl.useProgram(progWorld); bindWorldUniforms(progWorld, UW, envLight, opacity, debug, [0, 0, 0]);
		for (const g of scene.groups) {
			const p = g.plan, albedo = p.binding.sheet === "facade-modular" ? TEX.facadeAlbedo : TEX.roofAlbedo, mask = TEX.facadeMask;
			gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, albedo.tex); gl.uniform1i(UW.u_albedo, 0);
			gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, mask.tex); gl.uniform1i(UW.u_mask, 1);
			gl.uniform1i(UW.u_hasMask, p.maskUrl ? 1 : 0);
			gl.uniform4f(UW.u_rect, p.rect.u0, p.rect.v0, p.rect.u1, p.rect.v1);
			gl.uniform2f(UW.u_period, p.periodU, p.periodV);
			gl.uniform2f(UW.u_offset, p.offsetU, p.offsetV);
			gl.uniform1f(UW.u_flipV, p.flipV ? 1 : 0);
			gl.uniform1i(UW.u_uvMode, 0);
			gl.uniform1i(UW.u_maskMode, g.maskMode);
			gl.uniform1f(UW.u_roughness, MAT_ROUGH[g.material] || 0.7);
			gl.uniform3f(UW.u_idColor, g.idByte[0] / 255, g.idByte[1] / 255, g.idByte[2] / 255);
			gl.bindVertexArray(scene.vaoWorld);
			gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, g.firstIndex * 4);
			draws++; tris += g.count / 3;
		}
		if (scene.inst) {
			gl.useProgram(progProp); bindWorldUniforms(progProp, UP, envLight, opacity, debug, [0, 0, 0]);
			const p = scene.inst.plan, albedo = TEX.roofAlbedo, mask = TEX.facadeMask;
			gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, albedo.tex); gl.uniform1i(UP.u_albedo, 0);
			gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, mask.tex); gl.uniform1i(UP.u_mask, 1);
			gl.uniform1i(UP.u_hasMask, 0);
			gl.uniform4f(UP.u_rect, p.rect.u0, p.rect.v0, p.rect.u1, p.rect.v1);
			gl.uniform2f(UP.u_period, 1, 1); gl.uniform2f(UP.u_offset, 0, 0); gl.uniform1f(UP.u_flipV, 0);
			gl.uniform1i(UP.u_uvMode, 1); gl.uniform1i(UP.u_maskMode, 0); gl.uniform1f(UP.u_roughness, MAT_ROUGH["roof-prop"]);
			gl.uniform3f(UP.u_idColor, MAT_ID_COLORS[5][0] / 255, MAT_ID_COLORS[5][1] / 255, MAT_ID_COLORS[5][2] / 255);
			gl.bindVertexArray(scene.inst.vao);
			gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, scene.inst.n);
			draws++; tris += 36 / 2 * scene.inst.n;
		}
		gl.bindVertexArray(null);
		return { draws, tris };
	}
	function drawWorldPass(sceneKey, poseKey, celestial, opts, debug, opacity) {
		const scene = scenesBuilt[sceneKey];
		const pose = SCENES[sceneKey].poses[poseKey] || SLOPE_POSE;
		const cam = cameraPose(pose, W / H); CURRENT_VP = cam.vp;
		const light = AtlasWorld.lightContractFor(celestial, opts || {});
		const envLight = Object.assign({}, light, { camPosENU: cam.eyeENU });
		const dayVisible = debug !== 0 ? true : light.optionalDaySurfacesVisible;
		const useOpacity = debug !== 0 ? 1.0 : (light.optionalDaySurfaceOpacity ?? 1);
		drawBackground(light, light.nightFactor > 0.5 ? 0.32 : 0.78);
		gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clear(gl.DEPTH_BUFFER_BIT);
		let draws = 0, tris = 0;
		if (dayVisible && useOpacity > 0.001 && scene) {
			if (debug === 0 && useOpacity < 0.999) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
			const r = drawSceneBody(scene, light, envLight, useOpacity, debug); draws = r.draws; tris = r.tris;
		}
		gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
		if (debug === 0 && !light.optionalDaySurfacesVisible && light.nativeWindowsVisibility > 0.5) {
			gl.useProgram(progFlat);
			for (let i = 0; i < 12; i++) {
				const w = 0.035, h = 0.055, x0 = -0.33 + i * 0.06, y0 = -0.82;
				gl.uniform4f(gl.getUniformLocation(progFlat, "u_rect"), x0, y0, x0 + w, y0 + h);
				gl.uniform3fv(gl.getUniformLocation(progFlat, "u_colorLinear"), light.nativeWindowColorLinear);
				gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 6);
			}
		}
		gl.bindVertexArray(null);
		const err = gl.getError();
		return { ok: true, draws, tris, glError: err, camera: { eyeENU: cam.eyeENU, targetENU: cam.targetENU }, light, dayVisible, dayOpacity: useOpacity };
	}
	function drawSheet(mode, tex, params) {
		params = params || {};
		gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
		gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
		gl.useProgram(progSheet);
		gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(progSheet, "u_tex"), 0);
		gl.uniform1i(gl.getUniformLocation(progSheet, "u_mode"), mode);
		const r = params.rect || [0, 0, 1, 1], r2 = params.rect2 || r;
		gl.uniform4f(gl.getUniformLocation(progSheet, "u_rect"), r[0], r[1], r[2], r[3]);
		gl.uniform4f(gl.getUniformLocation(progSheet, "u_rect2"), r2[0], r2[1], r2[2], r2[3]);
		gl.uniform1f(gl.getUniformLocation(progSheet, "u_repeatU"), params.repeatU ?? 1);
		gl.uniform1i(gl.getUniformLocation(progSheet, "u_checkerAlpha"), params.checkerAlpha ? 1 : 0);
		gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3);
		return { ok: true, glError: gl.getError(), draws: 1 };
	}
	function sheetRect(family, cell) { const r = AtlasWorld.islandRectFor(family, cell); return [r.u0, r.v0, r.u1, r.v1]; }
	function readPixels() { const buf = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf); return buf; }
	function labFromRgb(r, g, b) {
		const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
		const R = lin(r), G = lin(g), B = lin(b);
		const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
		const Y = (0.2126729 * R + 0.7151522 * G + 0.072175 * B);
		const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
		const f = (t) => t > 0.008856451679 ? Math.cbrt(t) : 7.787037 * t + 16 / 116;
		const fx = f(X), fy = f(Y), fz = f(Z);
		return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
	}
	function analyzeRgb(pixels, mask, pred) {
		let n = 0, sumL = 0, sumA = 0, sumB = 0, minL = Infinity, maxL = -Infinity, maxA = 0, maxB = 0, sr = 0, sg = 0, sb = 0;
		const levels = new Set();
		for (let i = 0; i < W * H; i++) {
			if (!pred(mask[i])) continue;
			const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
			if (r < 4 && g < 4 && b < 4) continue;
			const lab = labFromRgb(r, g, b); const L = lab[0], A = lab[1], B = lab[2];
			n++; sumL += L; sumA += A; sumB += B; sr += r; sg += g; sb += b;
			if (L < minL) minL = L; if (L > maxL) maxL = L;
			if (Math.abs(A) > maxA) maxA = Math.abs(A); if (Math.abs(B) > maxB) maxB = Math.abs(B);
			levels.add(Math.round(L));
		}
		if (!n) return { pixels: 0 };
		return { pixels: n, meanRgb: [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)], meanLab: [+(sumL / n).toFixed(2), +(sumA / n).toFixed(2), +(sumB / n).toFixed(2)], minLstar: +minL.toFixed(2), maxLstar: +maxL.toFixed(2), absAstarMax: +maxA.toFixed(2), absBstarMax: +maxB.toFixed(2), distinctRoundedLevels: levels.size };
	}
	function roofClusters(pixels, mask) {
		const roofMask = new Uint8Array(W * H);
		for (let i = 0; i < W * H; i++) { const m = mask[i]; if (m === MAT_ID["roof-cap"] + 1 || m === MAT_ID.parapet + 1 || m === MAT_ID["roof-prop"] + 1) roofMask[i] = 1; }
		const visited = new Uint8Array(W * H), stack = new Int32Array(W * H), clusters = [];
		for (let i = 0; i < W * H; i++) {
			if (!roofMask[i] || visited[i]) continue;
			let top = 0, count = 0, sumR = 0, sumG = 0, sumB = 0; stack[top++] = i; visited[i] = 1;
			while (top > 0) {
				const idx = stack[--top]; count++; sumR += pixels[idx * 4]; sumG += pixels[idx * 4 + 1]; sumB += pixels[idx * 4 + 2];
				const x = idx % W, y = (idx - x) / W;
				if (x > 0 && roofMask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; stack[top++] = idx - 1; }
				if (x < W - 1 && roofMask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; stack[top++] = idx + 1; }
				if (y > 0 && roofMask[idx - W] && !visited[idx - W]) { visited[idx - W] = 1; stack[top++] = idx - W; }
				if (y < H - 1 && roofMask[idx + W] && !visited[idx + W]) { visited[idx + W] = 1; stack[top++] = idx + W; }
			}
			if (count >= 8) {
				const mr = Math.round(sumR / count), mg = Math.round(sumG / count), mb = Math.round(sumB / count);
				const lab = labFromRgb(mr, mg, mb);
				clusters.push({ pixels: count, meanRgb: [mr, mg, mb], meanLab: [+lab[0].toFixed(2), +lab[1].toFixed(2), +lab[2].toFixed(2)] });
			}
		}
		clusters.sort((a, b) => b.pixels - a.pixels);
		return { count: clusters.length, pixels: clusters.reduce((s, c) => s + c.pixels, 0), largest: clusters.slice(0, 8) };
	}

	// ---------- GPU gutter sampling check ----------
	let fbo = null;
	function initSampleFbo() {
		const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
		const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null); fbo = { fb, tex, ok };
	}
	async function sampleGpu(texObj, uv, lod) {
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fb); gl.viewport(0, 0, 1, 1);
		gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
		gl.useProgram(progSample);
		gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texObj.tex); gl.uniform1i(gl.getUniformLocation(progSample, "u_tex"), 0);
		gl.uniform2f(gl.getUniformLocation(progSample, "u_uv"), uv[0], uv[1]);
		gl.uniform1f(gl.getUniformLocation(progSample, "u_lod"), lod);
		gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3);
		const out = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null); return out;
	}
	async function gutterCheck() {
		initSampleFbo();
		if (!fbo.ok) return { ok: false, error: "fbo incomplete" };
		const cases = [
			{ name: "facade-albedo", tex: TEX.facadeAlbedo, records: E["facade-modular"].files.albedo.desktop, family: "facade-modular", cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15] },
			{ name: "facade-mask", tex: TEX.facadeMask, records: E["facade-modular"].files.mask.desktop, family: "facade-modular", cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15] },
			{ name: "roof-albedo", tex: TEX.roofAlbedo, records: E["roofscape-modular"].files.albedo.desktop, family: "roofscape-modular", cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
		];
		let samples = 0, mismatches = 0, maxDelta = 0, worst = null;
		for (const c of cases) {
			const cached = [];
			for (let l = 0; l < c.records.length; l++) cached.push(await imageDataFor(c.records[l].url));
			for (let l = 0; l < c.records.length; l++) {
				const img = cached[l]; const size = img.width;
				for (const cell of c.cells) {
					const r = AtlasWorld.islandRectFor(c.family, cell);
					const px0 = Math.round(r.u0 * size), px1 = Math.max(px0, Math.round(r.u1 * size) - 1);
					const py0 = Math.round(r.v0 * size), py1 = Math.max(py0, Math.round(r.v1 * size) - 1);
					const midX = Math.floor((px0 + px1) / 2), midY = Math.floor((py0 + py1) / 2);
					// Sample texel centers: border content texel and the adjacent 1-texel gutter outside it.
					// A correct gutter replicates the border texel, so GPU sampling at the gutter center equals it.
					const points = [
						{ uv: [(midX + 0.5) / size, (py0 - 0.5) / size], ref: [midX, py0], kind: "top-gutter" },
						{ uv: [(midX + 0.5) / size, (py1 + 1.5) / size], ref: [midX, py1], kind: "bottom-gutter" },
						{ uv: [(px0 - 0.5) / size, (midY + 0.5) / size], ref: [px0, midY], kind: "left-gutter" },
						{ uv: [(px1 + 1.5) / size, (midY + 0.5) / size], ref: [px1, midY], kind: "right-gutter" },
						{ uv: [(px0 + 0.5) / size, (midY + 0.5) / size], ref: [px0, midY], kind: "left-border" },
						{ uv: [(px1 + 0.5) / size, (midY + 0.5) / size], ref: [px1, midY], kind: "right-border" },
						{ uv: [(midX + 0.5) / size, (py0 + 0.5) / size], ref: [midX, py0], kind: "top-border" },
						{ uv: [(midX + 0.5) / size, (py1 + 0.5) / size], ref: [midX, py1], kind: "bottom-border" },
					];
					for (const p of points) {
						const gpu = await sampleGpu(c.tex, p.uv, l);
						const ridx = (p.ref[1] * size + p.ref[0]) * 4;
						const ref = [img.data[ridx], img.data[ridx + 1], img.data[ridx + 2], img.data[ridx + 3]];
						let d = 0; for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(gpu[k] - ref[k]));
						samples++;
						if (d > maxDelta) { maxDelta = d; worst = { case: c.name, lod: l, cell, kind: p.kind, uv: p.uv, ref, point: p.ref, gpu: Array.from(gpu) }; }
						if (d > 4) mismatches++;
					}
				}
			}
		}
		return { ok: mismatches === 0, samples, mismatches, maxDelta, worst, tolerance: 4, note: "GPU textureLod samples at every island edge midpoint across all retained mip levels; expected equals the island border texel replicated into the gutter" };
	}

	// ---------- synthetic sloped patch under rotating light ----------
	let slopeScene = null;
	function buildSlopeScene() {
		const positions = [], normals = [], uvs = [], indices = [];
		function addPatch(center, t1, t2, n) {
			const base = positions.length / 3;
			const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
			for (const [a, b] of corners) {
				positions.push(center[0] + t1[0] * a + t2[0] * b, center[1] + t1[1] * a + t2[1] * b, center[2] + t1[2] * a + t2[2] * b);
				normals.push(n[0], n[1], n[2]);
				uvs.push(positions[positions.length - 3], positions[positions.length - 2]);
			}
			indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
		}
		const zN = 0.8660254;
		addPatch([-2.4, 0, 1.4], [1, 0, 0], [0, zN, 0.5], [0, -0.5, zN]);
		addPatch([2.4, 0, 1.4], [0, -1, 0], [zN, 0, 0.5], [-0.5, 0, zN]);
		const m = {
			positionsENU: new Float32Array(positions), normalsENU: new Float32Array(normals), uv: new Float32Array(uvs), indices: new Uint32Array(indices),
			features: [{ canonicalId: "synthetic:slope-patch", seed: 24680, openingMode: "material-only", openings: [] }],
			groups: [{ firstIndex: 0, count: 6, material: "roof-cap", feature: "synthetic:slope-patch" }, { firstIndex: 6, count: 6, material: "roof-cap", feature: "synthetic:slope-patch" }],
			instances: [],
		};
		return makeSceneFromMesh(m, "slope");
	}
	function drawSlopeScene(celestial, debug) {
		if (!slopeScene) slopeScene = buildSlopeScene();
		const cam = cameraPose(SLOPE_POSE, W / H); CURRENT_VP = cam.vp;
		const light = AtlasWorld.lightContractFor(celestial, { day: "sunny" });
		const envLight = Object.assign({}, light, { camPosENU: cam.eyeENU });
		drawBackground(light, 0.62);
		gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clear(gl.DEPTH_BUFFER_BIT);
		gl.disable(gl.BLEND);
		drawSceneBody(slopeScene, light, envLight, 1, debug);
		gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
		return { ok: true, glError: gl.getError(), light, camera: { eyeENU: cam.eyeENU, targetENU: cam.targetENU } };
	}
	function slopeMetricsFor(celestial) {
		drawSlopeScene(celestial, 2); const mpx = readPixels();
		const lres = drawSlopeScene(celestial, 0); const lpx = readPixels();
		const idColor = MAT_ID_COLORS[MAT_ID["roof-cap"]];
		let leftN = 0, rightN = 0, leftL = 0, rightL = 0;
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
			const i = y * W + x;
			if (mpx[i * 4] === idColor[0] && mpx[i * 4 + 1] === idColor[1] && mpx[i * 4 + 2] === idColor[2]) {
				const r = lpx[i * 4], g = lpx[i * 4 + 1], b = lpx[i * 4 + 2];
				const L = labFromRgb(r, g, b)[0];
				if (x < W / 2) { leftN++; leftL += L; } else { rightN++; rightL += L; }
			}
		}
		return { leftPixels: leftN, rightPixels: rightN, leftMeanLstar: leftN ? +(leftL / leftN).toFixed(3) : null, rightMeanLstar: rightN ? +(rightL / rightN).toFixed(3) : null, glError: lres.glError, lightAz: celestial.azimuthDeg };
	}

	// ---------- init / frames / diagnostics ----------
	async function init() {
		await initTextures();
		const seamFx = await (await fetch("/fixtures/seam-block-real.json")).json();
		const gableFx = await (await fetch("/fixtures/gable.json")).json();
		const seamMesh = AtlasWorld.buildWorldMesh(seamFx, { expectedKitVersion: CFG.kitP05Id, expectedHashes: seamFx.contentHashes });
		const gableMesh = AtlasWorld.buildWorldMesh(gableFx, { expectedKitVersion: CFG.kitP05Id, expectedHashes: gableFx.contentHashes });
		async function digestArr(arr) { const h = await crypto.subtle.digest("SHA-256", new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)); return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join(""); }
		async function digestBlock(m) { const p = await digestArr(m.positionsENU), n = await digestArr(m.normalsENU), u = await digestArr(m.uv), i = await digestArr(m.indices); return { positions: p, normals: n, uv: u, indices: i, block: await digestArr(new TextEncoder().encode([p, n, u, i].join(":"))) }; }
		const seamDig = await digestBlock(seamMesh), gableDig = await digestBlock(gableMesh);
		scenesBuilt.seam = makeSceneFromMesh(seamMesh, "seam");
		scenesBuilt.recess = makeSceneFromMesh(gableMesh, "recess");
		return {
			ok: true, digests: { seam: seamDig, recess: gableDig },
			browserInfo: { renderer: diag.renderer, maxAniso, anisoCap, kitIdentityOk: AtlasWorld.KIT.hash12 === CFG.kit.hash12 },
			summary: {
				seam: { features: seamMesh.features.map((f) => ({ id: f.canonicalId, family: f.family, openingMode: f.openingMode, seed: f.seed, openings: f.openings.length, parapet: f.parapet, props: f.props.length })), triangles: seamMesh.triangleCount, groups: seamMesh.groups.length, planSummary: CFG.nodePlanSummary },
				recess: { features: gableMesh.features.map((f) => ({ id: f.canonicalId, family: f.family, openingMode: f.openingMode, seed: f.seed, openings: f.openings.length })), triangles: gableMesh.triangleCount, groups: gableMesh.groups.length },
			},
		};
	}
	function drawFrame(spec) {
		if (spec.type === "world") {
			const r = drawWorldPass(spec.scene, spec.pose, spec.celestial || { azimuthDeg: 180, elevationDeg: 60 }, spec.opts || {}, 0, 1);
			return { ok: true, glError: r.glError, draws: r.draws, tris: r.tris, camera: r.camera, dayVisible: r.dayVisible, dayOpacity: r.dayOpacity, light: { clockName: r.light.clockName, nightFactor: r.light.nightFactor, optionalDaySurfaceOpacity: r.light.optionalDaySurfaceOpacity, optionalDaySurfacesVisible: r.light.optionalDaySurfacesVisible, nativeWindowsVisibility: r.light.nativeWindowsVisibility, doubleShadow: r.light.doubleShadow } };
		}
		if (spec.type === "slope") {
			const r = drawSlopeScene(spec.celestial || { azimuthDeg: 180, elevationDeg: 30 }, 0);
			return { ok: true, glError: r.glError, camera: r.camera, light: { clockName: r.light.clockName, nightFactor: r.light.nightFactor } };
		}
		if (spec.type === "sheet") {
			let r;
			if (spec.kind === "roof3x3") r = drawSheet(1, TEX.roofAlbedo.tex, { rect: sheetRect("roofscape-modular", 0) });
			else if (spec.kind === "facade3x3") r = drawSheet(2, TEX.facadeAlbedo.tex, { rect: sheetRect("facade-modular", 0) });
			else if (spec.kind === "skyStrip") r = drawSheet(3, TEX.sky.tex, { repeatU: spec.repeatU || 2 });
			else if (spec.kind === "sea3x3") r = drawSheet(4, TEX.sea.tex, {});
			else if (spec.kind === "canopyAtlas") r = drawSheet(0, TEX.canopy.tex, { checkerAlpha: true });
			else if (spec.kind === "facadeAtlas") r = drawSheet(5, TEX.facadeAlbedo.tex, {});
			else if (spec.kind === "roofAtlas") r = drawSheet(5, TEX.roofAlbedo.tex, {});
			else if (spec.kind === "grazing") r = drawSheet(6, TEX.facadeAlbedo.tex, { rect: sheetRect("facade-modular", 0), rect2: sheetRect("roofscape-modular", 0) });
			else r = drawSheet(5, TEX.roofAlbedo.tex, {});
			return { ok: true, glError: r.glError };
		}
		return { ok: false, error: "unknown frame type" };
	}
	async function diagnostics() {
		const res = {};
		const jobs = [["seamBearingA", "seam", "bearingA"], ["seamBearingB", "seam", "bearingB"], ["recessBearingA", "recess", "bearingA"], ["recessBearingB", "recess", "bearingB"]];
		for (const job of jobs) {
			const label = job[0], sceneKey = job[1], poseKey = job[2];
			const celestial = { azimuthDeg: 180, elevationDeg: 60 };
			const mr = drawWorldPass(sceneKey, poseKey, celestial, { day: "sunny" }, 2, 1);
			const mpx = readPixels();
			const mask = new Uint8Array(W * H); const counts = new Array(MAT_NAMES.length).fill(0);
			for (let i = 0; i < W * H; i++) {
				const r = mpx[i * 4], g = mpx[i * 4 + 1], b = mpx[i * 4 + 2];
				let k = -1; for (let j = 0; j < MAT_ID_COLORS.length; j++) { const c = MAT_ID_COLORS[j]; if (c[0] === r && c[1] === g && c[2] === b) { k = j; break; } }
				if (k >= 0) { mask[i] = k + 1; counts[k]++; }
			}
			const ar = drawWorldPass(sceneKey, poseKey, celestial, { day: "sunny" }, 1, 1); const apx = readPixels();
			const albedoRoof = analyzeRgb(apx, mask, (m) => m === MAT_ID["roof-cap"] + 1 || m === MAT_ID.parapet + 1 || m === MAT_ID["roof-prop"] + 1);
			const albedoWall = analyzeRgb(apx, mask, (m) => m === MAT_ID.wall + 1);
			const lr = drawWorldPass(sceneKey, poseKey, celestial, { day: "sunny" }, 0, 1); const lpx = readPixels();
			const litRoof = analyzeRgb(lpx, mask, (m) => m === MAT_ID["roof-cap"] + 1 || m === MAT_ID.parapet + 1 || m === MAT_ID["roof-prop"] + 1);
			const litRoofClusters = roofClusters(lpx, mask);
			res[label] = { glErrors: [mr.glError, ar.glError, lr.glError], materialPixels: Object.fromEntries(MAT_NAMES.map((n, i) => [n, counts[i]])), albedoRoof, albedoWall, litRoof, litRoofClusters };
		}
		res.gutter = await gutterCheck();
		res.slope = { sunSouth: slopeMetricsFor({ azimuthDeg: 180, elevationDeg: 30 }), sunWest: slopeMetricsFor({ azimuthDeg: 270, elevationDeg: 30 }) };
		res.lightStates = {};
		for (const entry of [
			["noon", { azimuthDeg: 180, elevationDeg: 60 }, {}],
			["low", { azimuthDeg: 110, elevationDeg: 18 }, {}],
			["transition", { azimuthDeg: 100, elevationDeg: 8 }, {}],
			["night", { azimuthDeg: 0, elevationDeg: -15, source: "moon", intensityScale: 0.4 }, {}],
		]) {
			const l = AtlasWorld.lightContractFor(entry[1], entry[2]);
			res.lightStates[entry[0]] = { clockName: l.clockName, nightFactor: l.nightFactor, sunDirENU: l.sunDirENU, sunIntensity: l.sunIntensity, optionalDaySurfaceOpacity: l.optionalDaySurfaceOpacity, optionalDaySurfacesVisible: l.optionalDaySurfacesVisible, nativeWindowsVisibility: l.nativeWindowsVisibility, nativeWindowColorLinear: l.nativeWindowColorLinear, nightDayAlbedoInhibited: l.nightDayAlbedoInhibited, doubleShadow: l.doubleShadow, exposure: l.exposure, tonemap: l.tonemap, framebufferEncode: l.framebufferEncode };
		}
		return res;
	}
	window.__matPreview = { ready: init().catch((e) => ({ ok: false, errors: [String(e && e.message || e), String(e && e.stack || "")] })), drawFrame, diagnostics, errors: diag };
})();
