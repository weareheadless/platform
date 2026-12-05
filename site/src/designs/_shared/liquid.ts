/**
 * A WebGL image transition: a liquid ripple that carries one photo into the next, with a
 * slight colour split at its edge. Raw WebGL1, no library (a few KB instead of three.js).
 *
 *   const liquid = await liquidTransition(canvas, imgs);
 *   liquid.set(1.4)   // 40% of the way from photo 2 to photo 3
 *
 * Photos are drawn like object-fit: cover. Returns null when WebGL or the photos are not
 * available; the page then keeps its plain images.
 */
const VERTEX = `attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
const FRAGMENT = `precision mediump float;
uniform sampler2D a;uniform sampler2D b;uniform float t;uniform float time;uniform vec2 res;uniform vec2 ia;uniform vec2 ib;uniform vec2 origin;
varying vec2 v;
vec2 cover(vec2 uv,vec2 img){float rs=res.x/res.y;float ri=img.x/img.y;vec2 s=rs>ri?vec2(1.,ri/rs):vec2(rs/ri,1.);return (uv-.5)*s+.5;}
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
void main(){
 vec2 asp=vec2(res.x/res.y,1.);
 float d=distance(v*asp,origin*asp);
 float n=noise(v*3.5+time*.15)*.35+noise(v*9.-time*.1)*.12;
 float radius=t*1.9;
 float front=smoothstep(radius-.18,radius,d+n);
 float m=1.-front;
 float ring=exp(-pow((d+n-radius)*9.,2.))*(1.-abs(2.*t-1.));
 vec2 dir=normalize(v-origin+1e-4);
 vec2 wa=v+dir*ring*.06+dir*sin(d*38.-time*2.)*.004*(1.-m);
 vec2 wb=v-dir*ring*.05;
 float split=ring*.012;
 vec4 ca=texture2D(a,cover(wa,ia));
 vec2 cb=cover(wb,ib);
 vec4 col=vec4(texture2D(b,cb+vec2(split,0.)).r,texture2D(b,cb).g,texture2D(b,cb-vec2(split,0.)).b,1.);
 gl_FragColor=mix(ca,col,m)+ring*.06;
}`;

function texture(gl: WebGLRenderingContext, img: HTMLImageElement) {
	const tex = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
	return tex;
}

function loadImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.decoding = "async";
		img.onload = () => resolve(img);
		img.onerror = reject;
		img.src = src;
	});
}

export async function liquidTransition(canvas: HTMLCanvasElement, sources: string[]) {
	const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, alpha: false });
	if (!gl || sources.length < 2) return null;
	let images: HTMLImageElement[];
	try {
		images = await Promise.all(sources.map(loadImage));
	} catch {
		return null;
	}
	const compile = (type: number, source: string) => {
		const shader = gl.createShader(type)!;
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		return shader;
	};
	const program = gl.createProgram()!;
	gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
	gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
	gl.useProgram(program);
	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
	const at = gl.getAttribLocation(program, "p");
	gl.enableVertexAttribArray(at);
	gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
	const u = (name: string) => gl.getUniformLocation(program, name);
	const textures = images.map((img) => texture(gl, img));
	gl.uniform1i(u("a"), 0);
	gl.uniform1i(u("b"), 1);
	gl.uniform2f(u("origin"), 0.5, 0.42);

	let progress = 0;
	let frame = 0;
	let running = true;
	const resize = () => {
		const ratio = Math.min(devicePixelRatio, 1.75);
		canvas.width = Math.round(canvas.clientWidth * ratio);
		canvas.height = Math.round(canvas.clientHeight * ratio);
		gl.viewport(0, 0, canvas.width, canvas.height);
		gl.uniform2f(u("res"), canvas.width, canvas.height);
	};
	const draw = (now: number) => {
		const last = images.length - 1;
		const clamped = Math.min(Math.max(progress, 0), last);
		const index = Math.min(Math.floor(clamped), last - 1);
		const t = clamped - index;
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, textures[index]!);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, textures[index + 1]!);
		gl.uniform2f(u("ia"), images[index]!.naturalWidth, images[index]!.naturalHeight);
		gl.uniform2f(u("ib"), images[index + 1]!.naturalWidth, images[index + 1]!.naturalHeight);
		gl.uniform1f(u("t"), t);
		gl.uniform1f(u("time"), now / 1000);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		if (running) frame = requestAnimationFrame(draw);
	};
	resize();
	addEventListener("resize", resize);
	frame = requestAnimationFrame(draw);
	// Stop drawing while the canvas is off screen.
	const seen = new IntersectionObserver(([entry]) => {
		running = Boolean(entry?.isIntersecting);
		if (running) frame = requestAnimationFrame(draw);
		else cancelAnimationFrame(frame);
	});
	seen.observe(canvas);
	return {
		set(value: number) {
			progress = value;
		},
		destroy() {
			running = false;
			cancelAnimationFrame(frame);
			seen.disconnect();
			removeEventListener("resize", resize);
		},
	};
}
