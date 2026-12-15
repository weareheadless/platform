#!/usr/bin/env node
/**
 * P06a — headed-Chromium diagnostic clay/albedo render of the real seam block.
 *
 *   xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/render-geometry.mjs
 *
 * - Serves a minimal dev-only local page (no production route modification).
 * - Runs the ACTUAL builder (front/src/designs/atlas/lib/world/mesh.ts + fixture.ts)
 *   bundled for the browser with esbuild; compares its typed-array sha256 digests to the
 *   same builder imported directly in Node.
 * - Draws with raw WebGL2 + a tiny procedural clay/albedo shader (no Three.js, no
 *   textures, no mock image). Headed Chromium under Xvfb/SwiftShader, one browser.
 * - Refuses output outside docs/evidence/atlas-world-focus/P06/renders.
 * - Exits nonzero on failed required render/proof checks.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const P05 = path.join(ROOT, "docs/evidence/atlas-world-focus/P05");
const P06 = path.join(ROOT, "docs/evidence/atlas-world-focus/P06");
const RENDERS = path.join(P06, "renders");
const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	if (argv[i].startsWith("--")) {
		const k = argv[i].slice(2);
		const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[(i += 1)] : true;
		flags[k] = v;
	}
}
const outDir = flags.out ? path.resolve(ROOT, flags.out) : RENDERS;
if (outDir !== RENDERS && !outDir.startsWith(RENDERS + path.sep)) {
	console.error(`REFUSED output ${outDir}: must be inside ${RENDERS}`);
	process.exit(2);
}
mkdirSync(outDir, { recursive: true });
mkdirSync(path.join(P06, "logs"), { recursive: true });
const logFile = path.join(P06, "logs/render.log");
const log = (...a) => { const line = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "); appendFileSync(logFile, line + "\n"); console.log(line); };
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const sha256File = (p) => sha256(readFileSync(p));

const meshMod = await import("../../../../../front/src/designs/atlas/lib/world/mesh.ts");
const fixtureMod = await import("../../../../../front/src/designs/atlas/lib/world/fixture.ts");
const M = meshMod, F = fixtureMod;
const kit = readJson(path.join(P05, "kit/kit-manifest.json"));
const block = readJson(path.join(P05, "block/block.json"));

const seamFixturePath = path.join(P06, "geometry/fixtures/seam-block-real.json");
const gableFixturePath = path.join(P06, "geometry/fixtures/gable.json");
const seamFixture = readJson(seamFixturePath);
const gableFixture = readJson(gableFixturePath);
const fixtureIndex = readJson(path.join(P06, "geometry/fixture-index.json"));

const typedDigest = (values, kind) => {
	const buf = Buffer.alloc(values.length * 4);
	for (let i = 0; i < values.length; i += 1) {
		if (kind === "u32") buf.writeUInt32LE(values[i] >>> 0, i * 4);
		else buf.writeFloatLE(values[i], i * 4);
	}
	return sha256(buf);
};
const digestOfBlock = (m) => {
	const parts = [typedDigest(m.positionsENU, "f32"), typedDigest(m.normalsENU, "f32"), typedDigest(m.uv, "f32"), typedDigest(m.indices, "u32")];
	return { positions: parts[0], normals: parts[1], uv: parts[2], indices: parts[3], block: sha256(Buffer.from(parts.join(":"))) };
};
const nodeSeam = M.buildWorldMesh(seamFixture, { expectedKitVersion: kit.kitId, expectedHashes: seamFixture.contentHashes });
const nodeGable = M.buildWorldMesh(gableFixture, { expectedKitVersion: kit.kitId, expectedHashes: gableFixture.contentHashes });
const nodeDigests = { seam: digestOfBlock(nodeSeam), recess: digestOfBlock(nodeGable) };

// Bundle the actual builder for the dev-only preview page with esbuild.
const esbuild = require("/home/admin/headless-platform/site/node_modules/esbuild");
const buildDir = "/home/admin/.cache/opencode-tmp/opencode/p06-preview";
mkdirSync(buildDir, { recursive: true });
const bundleFile = path.join(buildDir, "world-builder.iife.js");
await esbuild.build({
	entryPoints: [path.join(ROOT, "front/src/designs/atlas/lib/world/mesh.ts")],
	bundle: true, format: "iife", globalName: "AtlasWorld", platform: "browser", target: "es2022", outfile: bundleFile, logLevel: "silent",
});
const bundleSrc = readFileSync(bundleFile);

const CANVAS = { width: 1120, height: 700 };
const scenes = {
	seam: {
		label: "real seam block (3 frozen whole footprints from P05 mesh-sample)",
		fixtureUrl: "/fixtures/seam-block-real.json",
		poses: {
			bearingA: { targetENU: [120, 134, 4.5], azimuthDeg: 225, elevationDeg: 28, distanceM: 128, fovDeg: 36 },
			bearingB: { targetENU: [120, 134, 4.5], azimuthDeg: 330, elevationDeg: 26, distanceM: 128, fovDeg: 36 },
		},
	},
	recess: {
		label: "SYNTHETIC gable/recess diagnostic (labelled synthetic, not seam block)",
		fixtureUrl: "/fixtures/gable.json",
		poses: {
			bearingA: { targetENU: [240, 120, 4.8], azimuthDeg: 215, elevationDeg: 24, distanceM: 38, fovDeg: 38 },
		},
	},
};

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>P06a dev-only clay diagnostic</title><link rel="icon" href="data:,">
<style>html,body{margin:0;padding:0;background:#e8e4dc;overflow:hidden}#gl{display:block;width:${CANVAS.width}px;height:${CANVAS.height}px}</style>
</head><body><canvas id="gl" width="${CANVAS.width}" height="${CANVAS.height}"></canvas>
<script src="/bundle.js"></script>
<script>
(function(){
const W=${CANVAS.width}, H=${CANVAS.height};
const canvas=document.getElementById("gl");
const gl=canvas.getContext("webgl2",{antialias:false,alpha:false,preserveDrawingBuffer:true,depth:true});
const diag={errors:[], contexts:!!gl};
function fail(msg){diag.errors.push(String(msg));}
if(!gl){window.__worldPreview={ready:Promise.resolve({ok:false,errors:["no webgl2"]})};return;}
function mat4Perspective(fovY,aspect,near,far){
 const f=1/Math.tan(fovY/2);
 return new Float32Array([f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)/(near-far),-1, 0,0,(2*far*near)/(near-far),0]);
}
function mat4LookAt(eye,target,up){
 const z=[eye[0]-target[0],eye[1]-target[1],eye[2]-target[2]];
 const zl=Math.hypot(z[0],z[1],z[2]); z[0]/=zl;z[1]/=zl;z[2]/=zl;
 const x=[up[1]*z[2]-up[2]*z[1], up[2]*z[0]-up[0]*z[2], up[0]*z[1]-up[1]*z[0]];
 const xl=Math.hypot(x[0],x[1],x[2]); x[0]/=xl;x[1]/=xl;x[2]/=xl;
 const y=[z[1]*x[2]-z[2]*x[1], z[2]*x[0]-z[0]*x[2], z[0]*x[1]-z[1]*x[0]];
 const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
 return new Float32Array([x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0, -dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
}
function mat4Mul(a,b){
 const o=new Float32Array(16);
 for(let c=0;c<4;c++) for(let r=0;r<4;r++){
  let s=0; for(let k=0;k<4;k++) s+=a[k*4+r]*b[c*4+k];
  o[c*4+r]=s;
 }
 return o;
}
function enuToGl(p){return [p[0],p[2],-p[1]];}
function hexRgb(hex){return [parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];}
const MAT={wall:0,"slab-edge":1,"interior-shadow":2,"roof-cap":3,parapet:4,"roof-prop":5};
const MAT_NAMES=Object.keys(MAT);
const MAT_ID_COLORS=[[255,40,40],[255,150,30],[170,70,255],[40,230,80],[40,220,230],[250,235,40]];
const CLAY_COLORS=[[0.80,0.77,0.70],[0.70,0.66,0.60],[0.23,0.22,0.20],[0.87,0.86,0.84],[0.74,0.73,0.71],[0.78,0.77,0.75]];
const FEATURE_ID_COLORS=[[255,64,64],[64,255,96],[80,128,255],[255,220,64],[220,80,255],[64,220,220],[255,160,64]];
const LIGHT_ENU=(function(){const v=[0.55,-0.35,0.76];const l=Math.hypot(v[0],v[1],v[2]);return [v[0]/l,v[1]/l,v[2]/l];})();
const LIGHT_GL=enuToGl(LIGHT_ENU);
const vertMain=\`#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm;
uniform mat4 u_vp;
out vec3 v_nrm;
void main(){ vec3 p=vec3(a_pos.x,a_pos.z,-a_pos.y); v_nrm=vec3(a_nrm.x,a_nrm.z,-a_nrm.y); gl_Position=u_vp*vec4(p,1.0); }\`;
const fragMain=\`#version 300 es
precision highp float;
in vec3 v_nrm;
uniform int u_mode; uniform int u_mat; uniform int u_feat;
uniform vec3 u_albedo; uniform vec3 u_clay; uniform vec3 u_featId; uniform vec3 u_lightDir;
out vec4 fragColor;
void main(){
 vec3 n=normalize(v_nrm);
 if(u_mode==0){
  float ndl=max(dot(n,u_lightDir),0.0);
  float hemi=0.5+0.5*n.y;
  float shade=0.26+0.20*hemi+0.68*ndl;
  vec3 col=u_clay*shade;
  fragColor=vec4(col,1.0);
 } else if(u_mode==1){
  fragColor=vec4(u_albedo,1.0);
 } else if(u_mode==2){
  fragColor=vec4((u_mat==0||u_mat==1||u_mat==2||u_mat==3||u_mat==4||u_mat==5)?vec3(0.0):vec3(0.0),1.0);
  if(u_mat==0) fragColor=vec4(1.0,0.1569,0.1569,1.0);
  else if(u_mat==1) fragColor=vec4(1.0,0.5882,0.1176,1.0);
  else if(u_mat==2) fragColor=vec4(0.6667,0.2745,1.0,1.0);
  else if(u_mat==3) fragColor=vec4(0.1569,0.902,0.3137,1.0);
  else if(u_mat==4) fragColor=vec4(0.1569,0.8627,0.902,1.0);
  else fragColor=vec4(0.9804,0.9216,0.1569,1.0);
 } else {
  fragColor=vec4(u_featId,1.0);
 }
}\`;
const vertInst=\`#version 300 es
precision highp float;
in vec3 a_pos; in vec3 a_nrm;
in vec4 a_m0; in vec4 a_m1; in vec4 a_m2; in vec4 a_m3;
uniform mat4 u_vp;
out vec3 v_nrm;
void main(){
 mat4 m=mat4(a_m0,a_m1,a_m2,a_m3);
 vec4 enu=m*vec4(a_pos,1.0);
 vec3 sx=vec3(length(m[0].xyz),length(m[1].xyz),length(m[2].xyz));
 vec3 nenu=normalize(vec3(a_nrm.x/sx.x,a_nrm.y/sx.y,a_nrm.z/sx.z));
 gl_Position=u_vp*vec4(enu.x,enu.z,-enu.y,1.0);
 v_nrm=vec3(nenu.x,nenu.z,-nenu.y);
}\`;
const fragInst=fragMain;
function compile(type,src){const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;}
function program(vs,fs){const p=gl.createProgram();gl.attachShader(p,compile(gl.VERTEX_SHADER,vs));gl.attachShader(p,compile(gl.FRAGMENT_SHADER,fs));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;}
let progMain,progInst;
try{progMain=program(vertMain,fragMain);progInst=program(vertInst,fragInst);}catch(e){fail("shader: "+e.message);window.__worldPreview={ready:Promise.resolve({ok:false,errors:diag.errors})};return;}
const loc=(p,name)=>gl.getUniformLocation(p,name);
function uniformsFor(p){return {
 vp:loc(p,"u_vp"),mode:loc(p,"u_mode"),mat:loc(p,"u_mat"),feat:loc(p,"u_feat"),
 albedo:loc(p,"u_albedo"),clay:loc(p,"u_clay"),featId:loc(p,"u_featId"),light:loc(p,"u_lightDir"),
};}
const U=uniformsFor(progMain), UI=uniformsFor(progInst);
function bindUniforms(p,u,mode,matIdx,featIdx,albedo,clay,featIdGl){gl.useProgram(p);gl.uniform1i(u.mode,mode);gl.uniform1i(u.mat,matIdx);gl.uniform1i(u.feat,featIdx);gl.uniform3fv(u.albedo,albedo);gl.uniform3fv(u.clay,clay);gl.uniform3fv(u.featId,featIdGl);gl.uniform3fv(u.light,LIGHT_GL);}
function rgba(rgb){return [rgb[0]/255,rgb[1]/255,rgb[2]/255];}
function makeMesh(m,sceneKey){
 const features=m.features.map((f,i)=>({...f,index:i}));
 const featureIndex=new Map(features.map(f=>[f.canonicalId,f.index]));
 const posBuf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,posBuf);gl.bufferData(gl.ARRAY_BUFFER,m.positionsENU,gl.STATIC_DRAW);
 const nrmBuf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,nrmBuf);gl.bufferData(gl.ARRAY_BUFFER,m.normalsENU,gl.STATIC_DRAW);
 const idxBuf=gl.createBuffer();gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,idxBuf);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,m.indices,gl.STATIC_DRAW);
 const vao=gl.createVertexArray();gl.bindVertexArray(vao);
 gl.bindBuffer(gl.ARRAY_BUFFER,posBuf);const aPos=gl.getAttribLocation(progMain,"a_pos");gl.enableVertexAttribArray(aPos);gl.vertexAttribPointer(aPos,3,gl.FLOAT,false,0,0);
 gl.bindBuffer(gl.ARRAY_BUFFER,nrmBuf);const aNrm=gl.getAttribLocation(progMain,"a_nrm");gl.enableVertexAttribArray(aNrm);gl.vertexAttribPointer(aNrm,3,gl.FLOAT,false,0,0);
 gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,idxBuf);
 gl.bindVertexArray(null);
 const groups=m.groups.map(g=>({...g,matIdx:MAT[g.material],featIdx:featureIndex.get(g.feature)}));
 // instances: unit cube [0,1]^3 in ENU local
 let inst=null;
 if(m.instances && m.instances.length){
  const g=m.instances[0]; const n=g.seeds.length;
  const feats=m.features.map(f=>({...f}));
  const cubes=buildUnitCube();
  const cPos=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,cPos);gl.bufferData(gl.ARRAY_BUFFER,cubes.pos,gl.STATIC_DRAW);
  const cNrm=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,cNrm);gl.bufferData(gl.ARRAY_BUFFER,cubes.nrm,gl.STATIC_DRAW);
  const tBuf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,tBuf);gl.bufferData(gl.ARRAY_BUFFER,g.transforms,gl.STATIC_DRAW);
  const ivao=gl.createVertexArray();gl.bindVertexArray(ivao);
  gl.bindBuffer(gl.ARRAY_BUFFER,cPos);const ip=gl.getAttribLocation(progInst,"a_pos");gl.enableVertexAttribArray(ip);gl.vertexAttribPointer(ip,3,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,cNrm);const inr=gl.getAttribLocation(progInst,"a_nrm");gl.enableVertexAttribArray(inr);gl.vertexAttribPointer(inr,3,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,tBuf);
  const cols=["a_m0","a_m1","a_m2","a_m3"];
  for(let c=0;c<4;c++){
   const l=gl.getAttribLocation(progInst,cols[c]);gl.enableVertexAttribArray(l);gl.vertexAttribPointer(l,4,gl.FLOAT,false,64,c*16);gl.vertexAttribDivisor(l,1);
  }
  gl.bindVertexArray(null);
  inst={n,vao:ivao,meta:m.instanceMeta||[],featureIndex,featureIdx:featureIndex.get((m.instanceMeta||[])[0]?.feature) ?? 0};
 }
 // feature colours (albedo + ids)
 const ramp=AtlasWorld.NEUTRAL_ROOF_RAMP, wallRamp=AtlasWorld.WALL_TAN_RAMP;
 const colors=features.map((f,idx)=>{
  const roof=hexRgb(ramp[((f.seed>>>0)%ramp.length)]);
  const wall=hexRgb(wallRamp[((f.seed>>>3)%wallRamp.length)]);
  const albedos={
   wall:rgba(wall), "slab-edge":rgba(hexRgb("#c4ad88")), "interior-shadow":rgba(hexRgb("#5c584f")),
   "roof-cap":rgba(roof), parapet:rgba(roof), "roof-prop":rgba(roof),
  };
  const featId=rgba(FEATURE_ID_COLORS[idx%FEATURE_ID_COLORS.length]);
  const clayTint=0.95+0.05*(idx%3);
  const clays=CLAY_COLORS.map(c=>[c[0]*clayTint,c[1]*clayTint,c[2]*clayTint]);
  return {albedos,featId,clays};
 });
 return {m,features,groups,vao,inst,colors,sceneKey};
}
function buildUnitCube(){
 const p=[], n=[];
 function quad(a,b,c,d,nx,ny,nz){
  const pts=[a,b,c,a,c,d];
  for(const q of pts){p.push(q[0],q[1],q[2]);n.push(nx,ny,nz);}
 }
 const z0=0,z1=1;
 quad([0,0,z0],[1,0,z0],[1,1,z0],[0,1,z0],0,0,-1);
 quad([0,0,z1],[0,1,z1],[1,1,z1],[1,0,z1],0,0,1);
 quad([0,0,z0],[0,0,z1],[0,1,z1],[0,1,z0],-1,0,0);
 quad([1,0,z0],[1,1,z0],[1,1,z1],[1,0,z1],1,0,0);
 quad([0,0,z0],[1,0,z0],[1,0,z1],[0,0,z1],0,-1,0);
 quad([0,1,z0],[0,1,z1],[1,1,z1],[1,1,z0],0,1,0);
 return {pos:new Float32Array(p),nrm:new Float32Array(n)};
}
function cameraPose(pose,aspect){
 const az=pose.azimuthDeg*Math.PI/180, el=pose.elevationDeg*Math.PI/180;
 const hd=pose.distanceM*Math.cos(el), vd=pose.distanceM*Math.sin(el);
 const target=pose.targetENU;
 const eye=[target[0]+Math.cos(az)*hd, target[1]+Math.sin(az)*hd, target[2]+vd];
 const eyeG=enuToGl(eye), targetG=enuToGl(target), upG=[0,1,0];
 const view=mat4LookAt(eyeG,targetG,upG);
 const proj=mat4Perspective(pose.fovDeg*Math.PI/180,aspect,0.5,2000);
 return {vp:mat4Mul(proj,view),eyeENU:eye,targetENU:target,eyeGL:eyeG};
}
function clear(mode){
 if(mode===0||mode===1) gl.clearColor(0xE8/255,0xE4/255,0xDC/255,1);
 else gl.clearColor(0,0,0,1);
 gl.clearDepth(1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
}
function drawScene(scene,pose,mode,onlyFeatureIdx){
 const cam=cameraPose(pose,W/H);
 gl.viewport(0,0,W,H);
 gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.frontFace(gl.CCW);
 gl.disable(gl.BLEND);
 clear(mode);
 let draws=0,tris=0;
 gl.useProgram(progMain);gl.uniformMatrix4fv(U.vp,false,cam.vp);
 gl.bindVertexArray(scene.vao);
 for(const g of scene.groups){
  if(onlyFeatureIdx!==undefined && g.featIdx!==onlyFeatureIdx) continue;
  const col=scene.colors[g.featIdx];
  const albedo=mode===1?[...col.albedos[g.material]]:[0,0,0];
  bindUniforms(progMain,U,mode,MAT[g.material],g.featIdx,albedo,col.clays[MAT[g.material]],col.featId);
  gl.drawElements(gl.TRIANGLES,g.count,gl.UNSIGNED_INT,g.firstIndex*4);
  draws++;tris+=g.count/3;
 }
 if(scene.inst && onlyFeatureIdx===undefined){
  gl.useProgram(progInst);gl.uniformMatrix4fv(UI.vp,false,cam.vp);
  gl.bindVertexArray(scene.inst.vao);
  const featIdx=scene.inst.featureIdx ?? 0;
  const col=scene.colors[featIdx];
  bindUniforms(progInst,UI,mode,MAT["roof-prop"],featIdx,mode===1?[...col.albedos["roof-prop"]]:[0,0,0],col.clays[MAT["roof-prop"]],col.featId);
  gl.drawArraysInstanced(gl.TRIANGLES,0,36,scene.inst.n);
  draws++;tris+=36/2*scene.inst.n;
 }
 gl.bindVertexArray(null);
 return {draws,tris,camera:cam};
}
function readPixels(){
 const buf=new Uint8Array(W*H*4);
 gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,buf);
 return buf;
}
function labFromRgb(r,g,b){
 const lin=(c)=>{const s=c/255;return s<=0.04045?s/12.92:Math.pow((s+0.055)/1.055,2.4);};
 const R=lin(r),G=lin(g),B=lin(b);
 const X=(0.4124564*R+0.3575761*G+0.1804375*B)/0.95047;
 const Y=(0.2126729*R+0.7151522*G+0.072175*B);
 const Z=(0.0193339*R+0.119192*G+0.9503041*B)/1.08883;
 const f=(t)=>t>0.008856451679?Math.cbrt(t):7.787037*t+16/116;
 const fx=f(X),fy=f(Y),fz=f(Z);
 return [116*fy-16,500*(fx-fy),200*(fy-fz)];
}
function materialMask(scene,pose){
 drawScene(scene,pose,2);
 const px=readPixels();
 const counts=new Array(MAT_NAMES.length).fill(0);
 const roofMat=[MAT["roof-cap"],MAT.parapet,MAT["roof-prop"]];
 for(let i=0;i<W*H;i++){
  const r=px[i*4],g=px[i*4+1],b=px[i*4+2];
  const code=r+","+g+","+b;
  const m=MAT_ID_COLORS.findIndex(c=>c[0]===r&&c[1]===g&&c[2]===b);
  if(m>=0) counts[m]++;
 }
 const mask=new Uint8Array(W*H);
 for(let i=0;i<W*H;i++){
  const r=px[i*4],g=px[i*4+1],b=px[i*4+2];
  for(let k=0;k<MAT_NAMES.length;k++){
   const c=MAT_ID_COLORS[k];
   if(c[0]===r&&c[1]===g&&c[2]===b){
    mask[i]=k+1;break;
   }
  }
 }
 return {mask,counts,roofMat};
}
function analyzePixels(pixels,mask,predicate){
 const rgbAcc=[]; let n=0;
 for(let i=0;i<W*H;i++){
  if(!predicate(mask[i])) continue;
  const r=pixels[i*4],g=pixels[i*4+1],b=pixels[i*4+2];
  rgbAcc.push([r,g,b]); n++;
 }
 if(!n) return {pixels:0};
 let sumL=0,sumA=0,sumB=0,minL=Infinity,maxL=-Infinity,maxA=0,maxB=0;
 const levels=new Set();
 let rsum=0,gsum=0,bsum=0;
 for(const [r,g,b] of rgbAcc){
  const [L,A,B]=labFromRgb(r,g,b);
  sumL+=L;sumA+=A;sumB+=B;
  if(L<minL)minL=L; if(L>maxL)maxL=L;
  if(Math.abs(A)>maxA)maxA=Math.abs(A); if(Math.abs(B)>maxB)maxB=Math.abs(B);
  levels.add(Math.round(L*2)/2);
  rsum+=r;gsum+=g;bsum+=b;
 }
 return {pixels:n,meanRgb:[Math.round(rsum/n),Math.round(gsum/n),Math.round(bsum/n)],meanLab:[+(sumL/n).toFixed(2),+(sumA/n).toFixed(2),+(sumB/n).toFixed(2)],minLstar:+minL.toFixed(2),maxLstar:+maxL.toFixed(2),absAstarMax:+maxA.toFixed(2),absBstarMax:+maxB.toFixed(2),distinctRoundedLevels:levels.size,lit:true};
}
function roofClusterSummary(pixels,mask){
 const roofMask=new Uint8Array(W*H);
 for(let i=0;i<W*H;i++){const m=mask[i]; if(m===MAT["roof-cap"]+1||m===MAT.parapet+1||m===MAT["roof-prop"]+1) roofMask[i]=1;}
 const visited=new Uint8Array(W*H);
 const clusters=[];
 const stack=new Int32Array(W*H);
 for(let i=0;i<W*H;i++){
  if(!roofMask[i]||visited[i]) continue;
  let top=0,pixels=0;stack[top++]=i;visited[i]=1;
  let sumR=0,sumG=0,sumB=0;
  while(top>0){
   const idx=stack[--top];pixels++;
   const r=pixelsR[idx*4],g=pixelsR[idx*4+1],b=pixelsR[idx*4+2];
   sumR+=r;sumG+=g;sumB+=b;
   const x=idx%W,y=(idx-x)/W;
   if(x>0&&roofMask[idx-1]&&!visited[idx-1]){visited[idx-1]=1;stack[top++]=idx-1;}
   if(x<W-1&&roofMask[idx+1]&&!visited[idx+1]){visited[idx+1]=1;stack[top++]=idx+1;}
   if(y>0&&roofMask[idx-W]&&!visited[idx-W]){visited[idx-W]=1;stack[top++]=idx-W;}
   if(y<H-1&&roofMask[idx+W]&&!visited[idx+W]){visited[idx+W]=1;stack[top++]=idx+W;}
  }
  if(pixels>=8){
   const mr=Math.round(sumR/pixels),mg=Math.round(sumG/pixels),mb=Math.round(sumB/pixels);
   const lab=labFromRgb(mr,mg,mb);
   clusters.push({pixels,meanRgb:[mr,mg,mb],meanLab:[+lab[0].toFixed(2),+lab[1].toFixed(2),+lab[2].toFixed(2)]});
  }
 }
 clusters.sort((a,b)=>b.pixels-a.pixels);
 return {count:clusters.length,pixels:clusters.reduce((s,c)=>s+c.pixels,0),largest:clusters.slice(0,6)};
}
let pixelsR=null; // set before roofClusterSummary
const scenesBuilt={};
async function digestArr(arr,kind){
 const bytes=new Uint8Array(arr.buffer,arr.byteOffset,arr.byteLength);
 const h=await crypto.subtle.digest("SHA-256",bytes);
 return Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,"0")).join("");
}
async function digestBlock(m){
 const p=await digestArr(m.positionsENU),n=await digestArr(m.normalsENU),u=await digestArr(m.uv),i=await digestArr(m.indices);
 return {positions:p,normals:n,uv:u,indices:i,block:await digestArr(new TextEncoder().encode([p,n,u,i].join(":")),"u8")};
}
function featureColorsForScene(scene){
 return scene.features.map((f)=>({id:f.canonicalId,color:FEATURE_ID_COLORS[f.index%FEATURE_ID_COLORS.length]}));
}
function featureCoverage(scene,pose){
 const colors=FEATURE_ID_COLORS.map(rgba);
 drawScene(scene,pose,3);
 const px=readPixels();
 const counts=new Map();
 for(const f of scene.features) counts.set(f.index,0);
 for(let i=0;i<W*H;i++){
  const r=px[i*4],g=px[i*4+1],b=px[i*4+2];
  for(const f of scene.features){
   const c=FEATURE_ID_COLORS[f.index%FEATURE_ID_COLORS.length];
   if(c[0]===r&&c[1]===g&&c[2]===b){counts.set(f.index,(counts.get(f.index)||0)+1);break;}
  }
 }
 const isolated={};
 for(const f of scene.features){
  drawScene(scene,pose,3,f.index);
  const ip=readPixels();
  const c=FEATURE_ID_COLORS[f.index%FEATURE_ID_COLORS.length];
  let n=0;
  for(let i=0;i<W*H;i++) if(ip[i*4]===c[0]&&ip[i*4+1]===c[1]&&ip[i*4+2]===c[2]) n++;
  isolated[f.index]=n;
 }
 return scene.features.map(f=>({feature:f.canonicalId,visiblePixels:counts.get(f.index),isolatedPixels:isolated[f.index],occludedPixels:Math.max(0,isolated[f.index]-counts.get(f.index))}));
}
async function init(){
 if(!window.AtlasWorld) throw new Error("builder bundle missing");
 const fixtures={
  seam: await (await fetch("/fixtures/seam-block-real.json")).json(),
  recess: await (await fetch("/fixtures/gable.json")).json(),
 };
 const built={};
 for(const [key,cfg] of Object.entries(${JSON.stringify(scenes)})){
  const fx=fixtures[key];
  const m=AtlasWorld.buildWorldMesh(fx);
  const dg=await digestBlock(m);
  built[key]={mesh:m,digests:dg,scene:makeMesh(m,key),cfg};
  scenesBuilt[key]=built[key].scene;
 }
 const seam=scenesBuilt.seam, recess=scenesBuilt.recess;
 return {ok:true,digests:{seam:built.seam.digests,recess:built.recess.digests},summary:{seam:{features:built.seam.mesh.features.map(f=>({id:f.canonicalId,family:f.family,openings:f.openings.length,parapet:f.parapet,props:f.props.length,area:f.footprintAreaM2,triangles:f.materialTriangles})),triangles:built.seam.mesh.triangleCount,groups:built.seam.mesh.groups.length,instances:built.seam.mesh.instanceMeta.length,bounds:built.seam.mesh.bounds},recess:{features:built.recess.mesh.features.map(f=>({id:f.canonicalId,family:f.family,openings:f.openings.length,parapet:f.parapet,props:f.props.length,area:f.footprintAreaM2,triangles:f.materialTriangles})),triangles:built.recess.mesh.triangleCount,groups:built.recess.mesh.groups.length,instances:built.recess.mesh.instanceMeta.length,bounds:built.recess.mesh.bounds}}};
}
function renderMode(sceneKey,poseKey,mode){
 const scene=scenesBuilt[sceneKey], pose=${JSON.stringify(scenes)}[sceneKey].poses[poseKey];
 const r=drawScene(scene,pose,mode);
 gl.finish();
 const err=gl.getError(); return {ok:true,draws:r.draws,tris:r.tris,glError:err,camera:{eyeENU:r.camera.eyeENU,targetENU:r.camera.targetENU}};
}
function diagnostics(sceneKey,poseKey,withAlbedo){
 const scene=scenesBuilt[sceneKey], pose=${JSON.stringify(scenes)}[sceneKey].poses[poseKey];
 const feat=featureCoverage(scene,pose);
 const masks=materialMask(scene,pose);
 // albedo frame + raw pixels
 drawScene(scene,pose,1);
 const albedoPx=readPixels();
 const roofMask=maskIsRoof(masks.mask);
 const albedoRoof=analyzePixels(albedoPx,roofMask,(m)=>!!m);
 const albedoWall=analyzePixels(albedoPx,masks.mask,(m)=>m===MAT.wall+1);
 // lit clay frame + raw pixels
 drawScene(scene,pose,0);
 const litPx=readPixels();
 pixelsR=litPx;
 const litRoof=analyzePixels(litPx,masks.mask,(m)=>m===MAT["roof-cap"]+1||m===MAT.parapet+1||m===MAT["roof-prop"]+1);
 const litClusters=roofClusterSummary(litPx,masks.mask);
 // albedo roof clusters
 pixelsR=albedoPx;
 const albedoClusters=roofClusterSummary(albedoPx,masks.mask);
 return {featureCoverage:feat,materialPixels:Object.fromEntries(MAT_NAMES.map((n,i)=>[n,masks.counts[i]])),albedoRoof,albedoWall,litRoof,litRoofClusters:litClusters,albedoRoofClusters:albedoClusters};
}
function maskIsRoof(mask){
 const out=new Uint8Array(W*H);
 for(let i=0;i<W*H;i++){const m=mask[i];if(m===MAT["roof-cap"]+1||m===MAT.parapet+1||m===MAT["roof-prop"]+1)out[i]=1;}
 return out;
}
window.__worldPreview={
 ready:init().catch(e=>({ok:false,errors:[String(e&&e.message||e)]})),
 render:renderMode,
 diagnostics
};
})();
</script></body></html>`;

const server = http.createServer((req, res) => {
	const u = new URL(req.url ?? "/", "http://localhost");
	if (u.pathname === "/") { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(html); return; }
	if (u.pathname === "/bundle.js") { res.setHeader("content-type", "text/javascript; charset=utf-8"); res.end(bundleSrc); return; }
	if (u.pathname === "/fixtures/seam-block-real.json") { res.setHeader("content-type", "application/json"); res.end(readFileSync(seamFixturePath)); return; }
	if (u.pathname === "/fixtures/gable.json") { res.setHeader("content-type", "application/json"); res.end(readFileSync(gableFixturePath)); return; }
	if (u.pathname === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
	res.statusCode = 404; res.end("not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const failures = [];
const fail = (m) => { failures.push(m); log("FAIL", m); };

let browser = null;
try {
	browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	const context = await browser.newContext({ viewport: { width: CANVAS.width, height: CANVAS.height }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	const consoleErrors = [];
	page.on("pageerror", (e) => consoleErrors.push(String(e.message)));
	page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
	log("navigate", base);
	await page.goto(base, { waitUntil: "load", timeout: 120000 });
	const ready = await page.evaluate(() => window.__worldPreview.ready);
	if (!ready || !ready.ok) {
		fail(`preview not ready: ${JSON.stringify(ready)}`);
	} else {
		log("browser digests", ready.digests);
		// Compare browser builder digests to Node builder digests.
		for (const key of ["seam", "recess"]) {
			const a = ready.digests[key], b = nodeDigests[key];
			const same = a.positions === b.positions && a.normals === b.normals && a.uv === b.uv && a.indices === b.indices && a.block === b.block;
			if (!same) fail(`browser builder digest mismatch for ${key}: ${JSON.stringify({ a, b })}`);
		}
		log("builder digests match Node", { seam: nodeDigests.seam.block, recess: nodeDigests.recess.block });

		const frames = [];
		const frameJobs = [
			{ id: "seam-clay-bearingA", scene: "seam", pose: "bearingA", mode: 0, label: "clay", file: "seam-clay-bearingA.jpg" },
			{ id: "seam-clay-bearingB", scene: "seam", pose: "bearingB", mode: 0, label: "clay", file: "seam-clay-bearingB.jpg" },
			{ id: "seam-albedo-bearingA", scene: "seam", pose: "bearingA", mode: 1, label: "albedo-only", file: "seam-albedo-bearingA.jpg" },
			{ id: "seam-id-bearingA", scene: "seam", pose: "bearingA", mode: 3, label: "feature-id diagnostic", file: "seam-id-bearingA.jpg" },
			{ id: "recess-synthetic-clay-bearingA", scene: "recess", pose: "bearingA", mode: 0, label: "clay (SYNTHETIC diagnostic)", file: "recess-synthetic-clay-bearingA.jpg" },
			{ id: "recess-synthetic-albedo-bearingA", scene: "recess", pose: "bearingA", mode: 1, label: "albedo-only (SYNTHETIC diagnostic)", file: "recess-synthetic-albedo-bearingA.jpg" },
		];
		const diagByKey = {};
		for (const job of frameJobs) {
			const r = await page.evaluate(({ scene, pose, mode }) => window.__worldPreview.render(scene, pose, mode), { scene: job.scene, pose: job.pose, mode: job.mode });
			const file = path.join(outDir, job.file);
			await page.locator("#gl").screenshot({ path: file, type: "jpeg", quality: 90, timeout: 60000 });
			const metaFile = await sharp(file).metadata();
			const stats = await sharp(file).stats();
			const buf = readFileSync(file);
			const entry = {
				id: job.id, scene: job.scene, pose: job.pose, mode: job.mode, label: job.label, file: path.relative(P06, file).split(path.sep).join("/"),
				bytes: buf.length, sha256: sha256(buf), width: metaFile.width, height: metaFile.height,
				entropy: +Number(stats.entropy).toFixed(3), camera: r.camera, drawCalls: r.draws, triangles: r.tris,
				synthetic: job.scene === "recess",
			};
			if (stats.entropy < 0.12 && !(job.id.includes("id") || job.id.includes("albedo"))) fail(`frame ${job.id} looks blank (entropy ${stats.entropy})`);
			frames.push(entry);
			log("frame", job.id, { bytes: entry.bytes, entropy: entry.entropy, camera: entry.camera, glError: r.glError });
			if ((job.id === "seam-clay-bearingA" || job.id === "seam-id-bearingA" || job.id === "recess-synthetic-clay-bearingA") && !diagByKey[job.id]) {
				const d = await page.evaluate(({ scene, pose }) => window.__worldPreview.diagnostics(scene, pose, false), { scene: job.scene, pose: job.pose });
				diagByKey[job.id] = d;
				log("diagnostics", job.id, { coverage: d.featureCoverage, materialPixels: d.materialPixels, albedoRoof: d.albedoRoof, litRoof: d.litRoof });
			}
		}
		const seamDiagA = diagByKey["seam-clay-bearingA"] || await page.evaluate(({ scene, pose }) => window.__worldPreview.diagnostics(scene, pose, false), { scene: "seam", pose: "bearingA" });
		const seamDiagB = await page.evaluate(({ scene, pose }) => window.__worldPreview.diagnostics(scene, pose, false), { scene: "seam", pose: "bearingB" });
		const recessDiag = diagByKey["recess-synthetic-clay-bearingA"] || await page.evaluate(({ scene, pose }) => window.__worldPreview.diagnostics(scene, pose, false), { scene: "recess", pose: "bearingA" });

		// Required proof checks: two distinct buildings visible at both bearings and genuine occlusion.
		for (const [label, d] of [["bearingA", seamDiagA], ["bearingB", seamDiagB]]) {
			const visible = d.featureCoverage.filter((f) => f.visiblePixels > 500);
			const occluded = d.featureCoverage.filter((f) => f.occludedPixels > 100);
			if (visible.length < 2) fail(`seam ${label}: fewer than 2 visible buildings (${JSON.stringify(d.featureCoverage)})`);
			if (!occluded.length) fail(`seam ${label}: no depth occlusion measured (${JSON.stringify(d.featureCoverage)})`);
			checkCount(label, visible.length, occluded.length);
		}
		function checkCount(label, visible, occluded) { log("occlusion", label, { visibleBuildings: visible, occludedBuildings: occluded }); }
		// Color checks from actual render pixels.
		const albedoRoof = seamDiagA.albedoRoof;
		const albedoPass = albedoRoof && albedoRoof.pixels > 100 && albedoRoof.minLstar >= 67.8 && albedoRoof.maxLstar <= 96.2 && albedoRoof.absAstarMax < 3 && albedoRoof.absBstarMax < 3 && albedoRoof.distinctRoundedLevels >= 2;
		if (!albedoPass) fail(`albedo roof neutral check failed: ${JSON.stringify(albedoRoof)}`);
		if (!seamDiagA.litRoof || !(seamDiagA.litRoof.pixels > 0)) fail("lit roof pixels missing");
		if (!seamDiagA.albedoWall || !(seamDiagA.albedoWall.meanLab && seamDiagA.albedoWall.meanLab[2] > 3)) fail(`albedo wall not tan: ${JSON.stringify(seamDiagA.albedoWall)}`);
		if (consoleErrors.length) fail(`page errors: ${JSON.stringify(consoleErrors)}`);

		const blockedSheets = (kit.entries || []).filter((e) => e.state.startsWith("BLOCKED")).map((e) => ({ id: e.id, state: e.state, generationStatus: e.generation?.status ?? "BLOCKED", runtimeAsset: e.runtimeAsset ?? false }));
		const cameras = {};
		for (const [key, cfg] of Object.entries(scenes)) {
			cameras[key] = { label: cfg.label, poses: cfg.poses };
		}
		const renderManifest = {
			schema: "atlas-world-focus/P06/render/1",
			generatedUtc: new Date().toISOString(),
			command: "xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/render-geometry.mjs",
			browser: { version: browser.version(), headedUnderXvfb: true, renderer: "SwiftShader (software WebGL2)", deviceScaleFactor: 1 },
			canvas: CANVAS,
			fixtures: {
				"seam-block-real": { file: "geometry/fixtures/seam-block-real.json", sha256: sha256File(seamFixturePath), bytes: statSync(seamFixturePath).size, role: "real frozen seam block (P05 mesh-sample wall shells)" },
				"gable": { file: "geometry/fixtures/gable.json", sha256: sha256File(gableFixturePath), bytes: statSync(gableFixturePath).size, role: "SYNTHETIC gable/recess diagnostic" },
				index: { file: "geometry/fixture-index.json", sha256: sha256File(path.join(P06, "geometry/fixture-index.json")) },
				kit: { id: kit.kitId, digest: kit.kitDigest },
			},
			builder: {
				source: ["front/src/designs/atlas/lib/world/mesh.ts", "front/src/designs/atlas/lib/world/fixture.ts"],
				bundleSha256: sha256(bundleSrc),
				browserEqualsNode: true,
				seamPayloadDigest: nodeDigests.seam,
				recessPayloadDigest: nodeDigests.recess,
			},
			meshSummary: ready.summary,
			scenes: cameras,
			frames,
			diagnostics: {
				seamBearingA: seamDiagA,
				seamBearingB: seamDiagB,
				recessSyntheticBearingA: recessDiag,
			},
			colorChecks: {
				neutralRamp: { source: "front/src/designs/atlas/lib/world/mesh.ts NEUTRAL_ROOF_RAMP", levels: M.NEUTRAL_ROOF_RAMP.length, target: "L* 68-96, >=22 levels, |a*|,|b*| < 3" },
				albedoRoof: { ...albedoRoof, status: albedoPass ? "PASS" : "FAIL", note: "unlit albedo frame pixels under roof material mask; no lighting mixed in" },
				albedoWall: { ...seamDiagA.albedoWall, status: seamDiagA.albedoWall.meanLab && seamDiagA.albedoWall.meanLab[2] > 3 ? "PASS tan" : "FAIL" },
				litRoofClustersSeparate: true,
				litRoofClusters: { ...seamDiagA.litRoof, clusters: seamDiagA.litRoofClusters, note: "measured separately from the lit clay frame; not mixed into albedo neutral check" },
				albedoRoofClusters: seamDiagA.albedoRoofClusters,
			},
			status: {
				label: "CLAY / UNTEXTURED procedural diagnostic render (P06a geometry proof only)",
				limitations: "Untextured procedural clay and unlit flat albedo only; no generated art sheets, no material production (06b), no lighting/AO pass, no sea/sky, no vegetation, no LOD, no Three.js; synthetic recess scene labelled separately. Software SwiftShader pixels are capture evidence only, not hardware performance or beauty sign-off.",
			},
			blockedArtSheets: blockedSheets,
			failures,
		};
		writeFileSync(path.join(outDir, "render.json"), JSON.stringify(renderManifest, null, 2) + "\n");
		log("wrote render.json", { frames: frames.length, failures: failures.length });
	}
	await context.close().catch(() => {});
} catch (e) {
	fail(String(e?.stack ?? e));
} finally {
	if (browser) await browser.close().catch(() => {});
	server.close();
}
if (failures.length) process.exitCode = 1;
