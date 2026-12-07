/**
 * The hero's light field: a WebGL field of flowing light lines — cyan into violet on the
 * navy — behind the headline. Raw WebGL1, no library.
 *
 * - The pointer bends the flow like a lens and leaves a soft glow; scrolling the hero away
 *   pushes the flow forward and dims it.
 * - Drawn at a fraction of device resolution (the field is soft) and capped near 30 fps.
 * - Stops drawing while off screen or in a hidden tab.
 * - Returns null without WebGL; the page then keeps its static CSS gradient.
 */
const VERTEX = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 res;uniform float time;uniform vec2 mouse;uniform float scroll;uniform float power;
uniform vec3 c1;uniform vec3 c2;uniform vec3 bg;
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
 p+=(p-m)*-.2*exp(-md*md*3.2);
 float t=time*.05+scroll*.85;
 float w=fbm(p*1.25+vec2(0.,t));
 vec2 q=vec2(fbm(p*1.5+vec2(5.2,1.3)-t*.8),fbm(p*1.5+vec2(8.3,2.8)+t*.6));
 float coord=p.y*2.5+p.x*.7+(w+ (q.x-.5)*.6)*2.1+t*.9;
 float d=abs(fract(coord+.5)-.5);
 float line=smoothstep(.055,.0,d);
 float coord2=p.y*1.3-p.x*.55+(q.y-.5)*1.7-t*.55;
 float d2=abs(fract(coord2+.5)-.5);
 float line2=smoothstep(.16,.0,d2)*.55;
 float energy=(line+line2)*(.35+.65*smoothstep(.1,1.,w+q.y*.4));
 vec3 col=mix(c1,c2,clamp(uv.x*.7+w*.5+q.x*.25,0.,1.));
 float glow=exp(-md*md*5.5)*.22;
 vec3 o=bg+col*energy*.42*power+col*glow*power;
 o*=1.-.55*smoothstep(.55,1.25,length((uv-.5)*vec2(asp,1.)));
 o*=1.-scroll*.5;
 o+=(hash(gl_FragCoord.xy+fract(time))-.5)/255.;
 gl_FragColor=vec4(o,1.);
}`;

function hexToRgb(hex: string): [number, number, number] {
	const value = hex.replace("#", "");
	return [parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255];
}

export function mountField(field: HTMLElement): (() => void) | null {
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
	gl.uniform3fv(u("c1"), hexToRgb("#22e6f0"));
	gl.uniform3fv(u("c2"), hexToRgb("#9d8cff"));
	gl.uniform3fv(u("bg"), hexToRgb("#07080f"));
	gl.uniform1f(u("power"), 1);

	// The field is soft: draw it at a fraction of the screen's pixels, ratio capped.
	const resize = () => {
		const ratio = Math.min(devicePixelRatio || 1, 1.25) * 0.6;
		const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
		const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
		if (canvas.width === width && canvas.height === height) return;
		canvas.width = width;
		canvas.height = height;
		gl.viewport(0, 0, width, height);
		gl.uniform2f(uRes, width, height);
	};

	const target = { x: 0.5, y: 0.55 };
	const mouse = { x: 0.5, y: 0.55 };
	let scroll = 0;
	let visible = true;
	let frame = 0;
	let live = false;
	let lastDraw = 0;
	const start = performance.now() - Math.random() * 20000;
	const FRAME_MS = 1000 / 30; // capped near 30 fps: the field is ambient, not a game

	const onPointer = (event: PointerEvent) => {
		const box = canvas.getBoundingClientRect();
		target.x = (event.clientX - box.left) / Math.max(1, box.width);
		target.y = 1 - (event.clientY - box.top) / Math.max(1, box.height);
	};
	const onScroll = () => {
		const box = field.getBoundingClientRect();
		scroll = Math.min(1, Math.max(0, -box.top / Math.max(1, box.height)));
	};
	const draw = (now: number) => {
		frame = requestAnimationFrame(draw);
		if (now - lastDraw < FRAME_MS) return;
		lastDraw = now;
		mouse.x += (target.x - mouse.x) * 0.05;
		mouse.y += (target.y - mouse.y) * 0.05;
		gl.uniform1f(uTime, (now - start) / 1000);
		gl.uniform2f(uMouse, mouse.x, mouse.y);
		gl.uniform1f(uScroll, scroll);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		if (!live) {
			live = true;
			field.classList.add("is-live");
		}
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
	play();

	return () => {
		cancelAnimationFrame(frame);
		sizer.disconnect();
		seen.disconnect();
		removeEventListener("pointermove", onPointer);
		removeEventListener("scroll", onScroll);
		document.removeEventListener("visibilitychange", play);
	};
}

export default function (host: HTMLElement) {
	// Desktop, a real pointer, and enough cores: a phone never downloads this (the loader
	// gates it), and a weak machine keeps the static gradient.
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	if (!matchMedia("(min-width: 900px) and (hover: hover) and (pointer: fine)").matches) return;
	if ((navigator.hardwareConcurrency ?? 8) < 4) return;
	mountField(host);
}
