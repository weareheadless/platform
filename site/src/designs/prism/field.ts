/**
 * Prism's light field: a flowing, domain-warped noise field in the design's three colours,
 * drawn with raw WebGL1 (no library) on a canvas that is screen-blended over the hero.
 *
 * - The pointer bends the field like a lens and leaves a soft glow; scrolling the hero away
 *   pushes the flow forward and dims it.
 * - Rendered below device resolution (the field is soft), device pixel ratio capped.
 * - Stops drawing while off screen or in a hidden tab. Returns null without WebGL; the page
 *   then keeps its static CSS gradient.
 */
const VERTEX = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 res;uniform float time;uniform vec2 mouse;uniform float scroll;uniform float power;
uniform vec3 c1;uniform vec3 c2;uniform vec3 c3;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.;float a=.5;mat2 r=mat2(.8,.6,-.6,.8);
 for(int i=0;i<4;i++){v+=a*noise(p);p=r*p*2.02+vec2(1.7,9.2);a*=.5;}return v;}
void main(){
 vec2 uv=gl_FragCoord.xy/res;
 float asp=res.x/res.y;
 vec2 p=(uv-.5)*vec2(asp,1.);
 vec2 m=(mouse-.5)*vec2(asp,1.);
 float md=length(p-m);
 p+=(p-m)*-.22*exp(-md*md*3.5);
 float t=time*.045+scroll*.9;
 vec2 q=vec2(fbm(p*1.35+vec2(0.,t)),fbm(p*1.35+vec2(5.2,1.3)-t));
 vec2 r=vec2(fbm(p*1.5+3.2*q+vec2(1.7,9.2)+t*1.4),fbm(p*1.5+3.2*q+vec2(8.3,2.8)-t*1.1));
 float f=fbm(p*1.15+2.6*r);
 vec3 col=mix(c1,c2,clamp(f*f*2.4,0.,1.));
 col=mix(col,c3,clamp(length(q)*1.05-.25,0.,1.));
 float ridge=pow(1.-abs(f*2.-1.),7.);
 float energy=smoothstep(.18,1.,f*f*1.7+r.x*.45);
 vec3 o=col*energy*.95+col*ridge*.45;
 float side=mix(.32,1.,smoothstep(-.1,1.,uv.x*.85+uv.y*.35));
 o*=side;
 o+=mix(c2,c1,.4)*exp(-md*md*9.)*.2;
 o*=power*(1.-scroll*.55);
 o+=(hash(gl_FragCoord.xy+fract(time))-.5)/255.;
 gl_FragColor=vec4(o,1.);
}`;

/** A CSS colour as linear-ish 0..1 RGB, read through a probe element so var() and color-mix resolve. */
function rgbOf(host: HTMLElement, css: string): [number, number, number] {
	const probe = document.createElement("span");
	probe.style.cssText = `position:absolute;visibility:hidden;color:${css}`;
	host.append(probe);
	const value = getComputedStyle(probe).color;
	probe.remove();
	const srgb = value.match(/color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)/);
	if (srgb) return [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])];
	const rgb = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
	if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
	return [0.55, 0.48, 1];
}

export function lightField(field: HTMLElement, options: { power?: number } = {}) {
	const canvas = field.querySelector<HTMLCanvasElement>("canvas");
	if (!canvas) return null;
	const gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power", preserveDrawingBuffer: false });
	if (!gl) return null;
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
	const uRes = u("res"), uTime = u("time"), uMouse = u("mouse"), uScroll = u("scroll");
	gl.uniform3fv(u("c1"), rgbOf(field, "var(--pr-a)"));
	gl.uniform3fv(u("c2"), rgbOf(field, "var(--pr-b)"));
	gl.uniform3fv(u("c3"), rgbOf(field, "var(--pr-c)"));
	gl.uniform1f(u("power"), options.power ?? 1);

	// The field is soft: draw it at a fraction of the screen's pixels, ratio capped.
	const resize = () => {
		const ratio = Math.min(devicePixelRatio || 1, 1.5) * 0.55;
		const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
		const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
		if (canvas.width === width && canvas.height === height) return;
		canvas.width = width;
		canvas.height = height;
		gl.viewport(0, 0, width, height);
		gl.uniform2f(uRes, width, height);
	};

	const target = { x: 0.72, y: 0.62 };
	const mouse = { x: 0.72, y: 0.62 };
	let scroll = 0;
	let visible = true;
	let frame = 0;
	let live = false;
	const start = performance.now() - Math.random() * 20000;

	const onPointer = (event: PointerEvent) => {
		const box = canvas.getBoundingClientRect();
		target.x = (event.clientX - box.left) / box.width;
		target.y = 1 - (event.clientY - box.top) / box.height;
	};
	const onScroll = () => {
		const box = field.getBoundingClientRect();
		scroll = Math.min(1, Math.max(0, -box.top / Math.max(1, box.height)));
	};
	const draw = (now: number) => {
		mouse.x += (target.x - mouse.x) * 0.045;
		mouse.y += (target.y - mouse.y) * 0.045;
		gl.uniform1f(uTime, (now - start) / 1000);
		gl.uniform2f(uMouse, mouse.x, mouse.y);
		gl.uniform1f(uScroll, scroll);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		// First frame drawn: the canvas fades in over the static gradient.
		if (!live) {
			live = true;
			field.classList.add("is-live");
		}
		frame = requestAnimationFrame(draw);
	};
	const play = () => {
		cancelAnimationFrame(frame);
		if (visible && !document.hidden) frame = requestAnimationFrame(draw);
	};

	resize();
	onScroll();
	const sizer = new ResizeObserver(resize);
	sizer.observe(canvas);
	const seen = new IntersectionObserver(([entry]) => {
		visible = Boolean(entry?.isIntersecting);
		play();
	});
	seen.observe(field);
	addEventListener("pointermove", onPointer, { passive: true });
	addEventListener("scroll", onScroll, { passive: true });
	document.addEventListener("visibilitychange", play);

	return {
		destroy() {
			cancelAnimationFrame(frame);
			sizer.disconnect();
			seen.disconnect();
			removeEventListener("pointermove", onPointer);
			removeEventListener("scroll", onScroll);
			document.removeEventListener("visibilitychange", play);
		},
	};
}
