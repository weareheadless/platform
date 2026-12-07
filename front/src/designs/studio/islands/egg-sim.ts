/**
 * The stickman's world, and the performance he plays in it.
 *
 * No DOM, no React, no GSAP: this module simulates the character once,
 * deterministically, and bakes him into frames. The component that draws him
 * only reads those frames. That split is the point — every claim made about the
 * motion is a number `tests/egg-sim.test.mjs` checks, and the earlier versions
 * failed because they were judged from still pictures instead.
 *
 * ── The world ────────────────────────────────────────────────────────────
 *
 * In the mark's own 48-unit grid, for a 1440px page: the bar's bottom border
 * (`floor`, 66.95) is the only ground. The badge is a frame drawn on it, 38 × 39
 * units with a 3-unit band, sitting 24 units above that border. The frame's
 * opening has a sill along its inside bottom (`sill`, 40): his floor while he is
 * in the picture, and the ledge he climbs over to get back in.
 *
 * He has exactly five situations, and no others:
 *
 *   1. standing on the bar, or on the sill;
 *   2. sitting with his hip on one of those two edges;
 *   3. holding the sill with both hands, pulling up or lowering off;
 *   4. falling;
 *   5. painted in the logo.
 *
 * Anything else is reported by the gates as floating, which is how the previous
 * build's "he drifts sideways in mid-air" was found.
 *
 * ── Two structural rules ─────────────────────────────────────────────────
 *
 * **Hands are shoulder-relative.** A hand authored in world space is a target
 * the arm usually cannot reach, so the IK clamps it into a stub and the bug is
 * invisible. Every hand here is an offset from the shoulder, clamped at
 * `ARM · 0.94`, so the arm always has a bend in it and the reach gate measures
 * what was actually asked for.
 *
 * **Sitting and standing are staged.** A body cannot move from standing to
 * sitting in one interpolation: it squats with both feet planted, puts its hip
 * on the edge, and only then swings its legs over. Each stage keeps a contact.
 * Doing it in one tween is what made him drift through the air.
 */

/* ── the rig, in the mark's own 48-unit grid ────────────────────────────── */

/* These are the drawing's own numbers, not a sketch of them.
   `scripts/mark-skeleton.py` thins `public/brand-mark-figure.png` to a skeleton
   and reads its joints, and what it reports is a walker 25 units tall inside a
   38-unit badge with a 13.3-unit spine, 12.8-unit legs and a long, nearly
   straight arm. The rig before this had a 9.4 spine and a 4.6 head radius, which
   is why the live figure read as a different, smaller character squatting in the
   logo's box.

   The mark, in its 48-unit grid: hip (21.3, 29.8), shoulder (21.7, 16.5), neck
   tip (22.0, 12.5), back foot (12.6, 37.0), front foot (32.0, 36.4), hand
   (11.5, 23.5), ring centre (32.5, 13.0) with radii 4.75 / 2.46. */
export const RIG = {
  thigh: 6.4,
  shin: 6.4,
  /* the torso is longer than the legs, as the drawing has it, and this is the
     number that decides whether he reads as a person */
  spine: 12.8,
  /* arms out-reach the spine, or a body sitting on a ledge cannot put a hand on
     that ledge and the IK folds the limb into its lap */
  upper: 6.6,
  fore: 6.5,
  /** the ring is his head: the mark's own head, at the mark's own radius */
  ringR: 3.5,
  stroke: 2.8,
}

export const LEG = RIG.thigh + RIG.shin /* 12.8 */
export const ARM = RIG.upper + RIG.fore /* 13.1 */

/** the neck, from the shoulder up to where the ring sits */
export const NECK = 3.0

/** hip height above a surface when he stands with a bend left in the knee */
export const HIP_H = 12.0

/** Where the ring sits when he wears it: on the neck's tip, so it reads as a
    head and not as a ball parked beside him. The mark draws it out to the side
    because its walker is headless — and the first thing he does when he comes
    alive is pick it up and put it on, which is the one gesture that explains the
    mark's own composition. The offset is from the shoulder, in the body's
    frame. */
export const HEAD = { x: 0.2, y: -NECK }

/** one gravity for him and for the ball, world units per second squared */
export const GRAVITY = 340

/**
 * The two numbers that decide when a visitor sees him move, kept here rather
 * than in the renderer so they are read from one place and can be asserted.
 *
 * `MARK_HOLD` is the performance's opening: he stands as the drawing, exactly as
 * the logo paints him, and that stillness is what makes the crossfade into the
 * live figure read as the drawing coming alive rather than as a logo that
 * glitched. `START_DELAY` is the wait before playback begins at all.
 *
 * They were owned by two files once — a 1.5s delay in the renderer on top of a
 * 2.2s beat in the simulation — and each looked reasonable in isolation while
 * together they left the navigation bar motionless for 3.7s. Nothing a visitor
 * sees should take longer than a few seconds to start.
 */
export const MARK_HOLD = 2.2
export const START_DELAY = 0.3

/** the longest acceptable wait from the logo being on screen to it moving */
export const START_BUDGET = 3

/* the ball: a dead bounce, and a little drag while it rolls */
const REST = 0.58
const ROLL_DRAG = 0.986

/** simulation ticks per second, and baked frames per second */
export const TICK = 120
export const FPS = 60
const DT = 1 / TICK

/* ── geometry ───────────────────────────────────────────────────────────── */

export type Geo = {
  /** y of the bar's bottom border: the ground */
  floor: number
  /** the flat part of that border, between the rounded ends */
  x0: number
  x1: number
  /** radius of the rounded ends, which the ball rolls up and back down */
  capR: number
  /** the badge's artwork box, in the same units */
  frame: { x: number; y: number; w: number; h: number }
  /** thickness of the frame's band */
  band: number
}

export const openOf = (g: Geo) => ({
  x0: g.frame.x + g.band,
  x1: g.frame.x + g.frame.w - g.band,
  y0: g.frame.y + g.band,
  y1: g.frame.y + g.frame.h - g.band,
})

/**
 * How far above the frame's inner bottom edge the drawing puts his feet.
 *
 * The logo's walker does not stand on the band: in the artwork his foot
 * centrelines are at y 36.7, while the band's inner edge is at 40. That is a fact
 * about the drawing, and the surface he stands on inside the picture has to be
 * where the drawing's feet are, or the animation opens on a body floating three
 * units above the floor it is drawn on.
 */
export const SILL_INSET = 3.0

/** the sill: the picture's own floor, and the ledge he climbs over to get back
    into it */
export const sillOf = (g: Geo) => openOf(g).y1 - SILL_INSET

/* ── pose ───────────────────────────────────────────────────────────────── */

export type Vec = { x: number; y: number }

export type Pose = {
  hx: number
  hy: number
  torso: number
  fL: Vec
  fR: Vec
  /** hands are absolute, but always built from a shoulder-relative offset */
  hL: Vec
  hR: Vec
  sx: number
  sy: number
}

/** the column layout of a baked frame */
export const F = {
  hx: 0,
  hy: 1,
  torso: 2,
  fLx: 3,
  fLy: 4,
  fRx: 5,
  fRy: 6,
  hLx: 7,
  hLy: 8,
  hRx: 9,
  hRy: 10,
  sx: 11,
  sy: 12,
  rx: 13,
  ry: 14,
  rrot: 15,
  rsx: 16,
  rsy: 17,
  op: 18,
  painted: 19,
  detached: 20,
  /** bits: 1 foot · 2 other foot · 4 hip on an edge · 8 both hands */
  support: 21,
  airborne: 22,
  /** bits: 1 left foot planted · 2 right foot planted */
  stance: 23,
  /** the ring is the drawing's own: parked where the logo paints it */
  parked: 24,
  /** how much of the head this layer draws: 1 - painted while it is the
      drawing's, 1 once it is his. Exactly one layer draws the head, on every
      frame, the same rule the body obeys. */
  ringOp: 25,
} as const

export const COLS = Object.keys(F).length

export type Track = {
  fps: number
  duration: number
  data: Float32Array
  count: number
  acts: { name: string; at: number }[]
}

const rad = (d: number) => (d * Math.PI) / 180
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
const lerp = (a: number, b: number, u: number) => a + (b - a) * u
const smooth = (u: number) => u * u * (3 - 2 * u)

export const shoulderOf = (hip: Vec, torso: number): Vec => {
  const a = rad(-90 + torso)
  return { x: hip.x + RIG.spine * Math.cos(a), y: hip.y + RIG.spine * Math.sin(a) }
}

/** the tip of his neck: where the ring rests when he wears it */
export const neckOf = (hip: Vec, torso: number): Vec => {
  const a = rad(-90 + torso)
  return {
    x: hip.x + (RIG.spine + NECK) * Math.cos(a),
    y: hip.y + (RIG.spine + NECK) * Math.sin(a),
  }
}

/** the longest a hand may be asked to reach: a little short of the chain, so the
    elbow always keeps a bend rather than locking out into a wire */
export const HAND_MAX = ARM * 0.94

/** a hand offset from the shoulder, pulled inside `HAND_MAX` */
/** where the ring sits when he is wearing it: the mark's own composition, an
    offset in the body's frame (to the right of and above the neck), rotated with
    the torso. The one definition — the renderer, the simulation and the gates all
    read this, so they cannot disagree about where his head is. */
export function headOf(hip: Vec, torso: number): Vec {
  const sh = shoulderOf(hip, torso)
  const a = rad(torso)
  return {
    x: sh.x + HEAD.x * Math.cos(a) - HEAD.y * Math.sin(a),
    y: sh.y + HEAD.x * Math.sin(a) + HEAD.y * Math.cos(a),
  }
}

export function handAt(shoulder: Vec, x: number, y: number): Vec {
  const d = Math.hypot(x, y)
  if (d <= HAND_MAX || d === 0) return { x: shoulder.x + x, y: shoulder.y + y }
  return { x: shoulder.x + (x / d) * HAND_MAX, y: shoulder.y + (y / d) * HAND_MAX }
}

/** a foot target, pulled inside the leg's reach from the hip */
function footAt(hip: Vec, x: number, y: number): Vec {
  const dx = x - hip.x
  const dy = y - hip.y
  const d = Math.hypot(dx, dy)
  const max = LEG * 0.985
  if (d <= max || d === 0) return { x, y }
  return { x: hip.x + (dx / d) * max, y: hip.y + (dy / d) * max }
}

export function makePose(
  hip: Vec,
  torso: number,
  fL: Vec,
  fR: Vec,
  /** hand offsets from the shoulder, not world positions */
  hL: { x: number; y: number },
  hR: { x: number; y: number },
  sx = 1,
  sy = 1,
): Pose {
  const sh = shoulderOf(hip, torso)
  return {
    hx: hip.x,
    hy: hip.y,
    torso,
    fL: footAt(hip, fL.x, fL.y),
    fR: footAt(hip, fR.x, fR.y),
    hL: handAt(sh, hL.x, hL.y),
    hR: handAt(sh, hR.x, hR.y),
    sx,
    sy,
  }
}

/** move a hand to a world target, from the shoulder, inside its reach */
export function handTo(p: Pose, side: 'L' | 'R', to: Vec): Pose {
  const sh = shoulderOf({ x: p.hx, y: p.hy }, p.torso)
  const v = handAt(sh, to.x - sh.x, to.y - sh.y)
  return side === 'L' ? { ...p, hL: v } : { ...p, hR: v }
}

export const mix = (a: Pose, b: Pose, u: number): Pose => {
  const v = (p: Vec, q: Vec) => ({ x: lerp(p.x, q.x, u), y: lerp(p.y, q.y, u) })
  const hx = lerp(a.hx, b.hx, u)
  const hy = lerp(a.hy, b.hy, u)
  const torso = lerp(a.torso, b.torso, u)
  const hip = { x: hx, y: hy }
  const sh = shoulderOf(hip, torso)
  /* world-space, because a hand gripping a ledge has to stay on that ledge while
     the shoulder rises past it: an arc around the shoulder would swing it off */
  const handL = v(a.hL, b.hL)
  const handR = v(a.hR, b.hR)
  return {
    hx,
    hy,
    torso,
    fL: footAt(hip, v(a.fL, b.fL).x, v(a.fL, b.fL).y),
    fR: footAt(hip, v(a.fR, b.fR).x, v(a.fR, b.fR).y),
    hL: handAt(sh, handL.x - sh.x, handL.y - sh.y),
    hR: handAt(sh, handR.x - sh.x, handR.y - sh.y),
    sx: lerp(a.sx, b.sx, u),
    sy: lerp(a.sy, b.sy, u),
  }
}

/**
 * The logo's own drawing, measured from `public/brand-mark-figure.png` by
 * `scripts/mark-skeleton.py`.
 *
 * This is where the animation starts, and it is not a chosen pose: it is the
 * picture. The painted layer and the live figure are the same silhouette for the
 * length of the crossfade, so nothing jumps, and his head stays where the logo
 * draws it — beside a headless walker — until he picks it up.
 */
export const MARK = {
  hip: { x: 21.3, y: 29.8 },
  torso: 1.7,
  fL: { x: 12.6, y: 37.0 },
  fR: { x: 32.0, y: 36.4 },
  /** the one visible arm; the other is behind it in a side view */
  hand: { x: 11.5, y: 23.5 },
  ring: { x: 32.5, y: 13.0 },
}

/* ── the bar's surface, for the ball ────────────────────────────────────── */

export function surfaceAt(g: Geo, x: number): number {
  let d = 0
  if (x < g.x0) d = g.x0 - x
  else if (x > g.x1) d = x - g.x1
  if (d <= 0) return g.floor
  const r = g.capR
  const t = Math.min(d, r * 0.995)
  return g.floor - (r - Math.sqrt(Math.max(0, r * r - t * t)))
}

export function normalAt(g: Geo, x: number): Vec {
  let d = 0
  if (x < g.x0) d = g.x0 - x
  else if (x > g.x1) d = x - g.x1
  if (d <= 0) return { x: 0, y: -1 }
  const r = g.capR
  const t = Math.min(d, r * 0.995)
  const slope = t / Math.sqrt(Math.max(1e-6, r * r - t * t))
  const m = Math.hypot(slope, 1)
  return { x: slope / m, y: -1 / m }
}

/* ── the simulation ─────────────────────────────────────────────────────── */

/**
 * - `worn`: on his neck, sprung, so a step throws his head and it catches up;
 * - `held`: rigid between his hands, because a carried head does not lag;
 * - `free`: a real ball, under gravity, that bounces and rolls;
 * - `floating`: the mark's own ring, parked exactly where the logo paints it,
 *   while he is still a drawing.
 *
 * `floating` is not physics — nothing holds it — so it exists only for the
 * frames where the painted layer is what the viewer sees. That is what lets the
 * animation open on the logo itself instead of on a second circle appearing
 * beside it.
 */
type RingMode = 'worn' | 'held' | 'free' | 'floating'

/** how far a foot, hip or hand may be from a surface and still be on it */
const TOUCH = 0.75

export class Sim {
  readonly g: Geo
  t = 0
  body: Pose
  act = 'hold'
  painted = 1
  op = 0
  air = false
  stance = 0
  phase = 0
  dir = 1
  look = 0

  ring = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    rot: 0,
    w: 0,
    sx: 1,
    sy: 1,
    press: 0,
    mode: 'worn' as RingMode,
  }

  private data: number[] = []
  private acts: { name: string; at: number }[] = []
  private lastAct = ''
  private acc = 0

  constructor(g: Geo) {
    this.g = g
    const open = openOf(g)
    const sill = sillOf(g)
    const mid = (open.x0 + open.x1) / 2
    this.body = makePose(
      { x: mid, y: sill - HIP_H },
      3,
      { x: mid - 2, y: sill },
      { x: mid + 2, y: sill },
      { x: -1.3, y: 7.2 },
      { x: 1.3, y: 7.2 },
    )
    this.settleRing()
  }

  get r() {
    return RIG.ringR
  }

  surfaces(): { x0: number; x1: number; y: number }[] {
    const open = openOf(this.g)
    return [
      { x0: this.g.x0, x1: this.g.x1, y: this.g.floor },
      { x0: open.x0, x1: open.x1, y: sillOf(this.g) },
    ]
  }

  onSurface(p: Vec, pad = 0): boolean {
    for (const s of this.surfaces()) {
      if (Math.abs(p.y - s.y) <= TOUCH && p.x >= s.x0 - pad && p.x <= s.x1 + pad) return true
    }
    return false
  }

  settleRing() {
    const t = this.headTarget()
    this.ring.x = t.x
    this.ring.y = t.y
    this.ring.vx = 0
    this.ring.vy = 0
  }

  /** the ring changes holder: snap it to the new holder and drop the old
      spring's velocity. A hand-off is instantaneous; the lag belongs to wearing
      it on his neck, not to being carried. */
  handOver(mode: RingMode) {
    this.ring.mode = mode
    this.settleRing()
  }

  /** park the ring where the drawing puts it: beside a headless walker */
  parkRing(x: number, y: number) {
    this.ring.mode = 'floating'
    this.ring.x = x
    this.ring.y = y
    this.ring.vx = 0
    this.ring.vy = 0
    this.ring.rot = 0
    this.ring.sx = 1
    this.ring.sy = 1
  }

  private headTarget(): Vec {
    if (this.ring.mode === 'worn') {
      return headOf({ x: this.body.hx, y: this.body.hy }, this.body.torso)
    }
    return {
      x: (this.body.hL.x + this.body.hR.x) / 2,
      y: (this.body.hL.y + this.body.hR.y) / 2 + 1.2,
    }
  }

  private ringStep(dt: number) {
    const ring = this.ring
    ring.press *= Math.pow(0.03, dt)

    if (ring.mode === 'floating') {
      /* it is a painted element: it does not move until he touches it */
      ring.sx = 1
      ring.sy = 1
      return
    }

    if (ring.mode !== 'free') {
      const target = this.headTarget()
      /* worn: a spring, so a step throws his head and it catches up. Carried:
         rigid in the hands, because a head that lags behind the hand holding it
         is the definition of a prop being dragged. */
      const k = ring.mode === 'worn' ? 2600 : 5200
      const c = 2 * Math.sqrt(k) * (ring.mode === 'worn' ? 0.5 : 0.85)
      ring.vx += ((target.x - ring.x) * k - ring.vx * c) * dt
      ring.vy += ((target.y - ring.y) * k - ring.vy * c) * dt
      ring.x += ring.vx * dt
      ring.y += ring.vy * dt
      if (ring.mode === 'worn') {
        const d = ((this.look - ring.rot + 540) % 360) - 180
        ring.rot += clamp(d, -180, 180) * Math.min(1, dt * 11)
        ring.w = 0
      }
      return
    }

    ring.vy += GRAVITY * dt
    ring.x += ring.vx * dt
    ring.y += ring.vy * dt
    ring.rot += ring.w * dt

    const g = this.g
    const f = surfaceAt(g, ring.x)
    if (ring.y + this.r > f) {
      const n = normalAt(g, ring.x)
      ring.y = f - this.r
      const vn = ring.vx * n.x + ring.vy * n.y
      if (vn < 0) {
        const impact = -vn
        const tx = -n.y
        const ty = n.x
        const vt = (ring.vx * tx + ring.vy * ty) * ROLL_DRAG
        const bounce = impact > 18 ? impact * REST : 0
        ring.vx = n.x * bounce + tx * vt
        ring.vy = n.y * bounce + ty * vt
        if (bounce > 0) {
          ring.press = Math.min(1, impact / 130)
          ring.w = -vt / this.r
        }
        if (bounce === 0 && Math.abs(vt) < 0.7) {
          ring.vx = 0
          ring.vy = 0
          ring.w = 0
        }
      }
    }
  }

  supportOf(): number {
    const b = this.body
    let s = 0
    if (this.onSurface(b.fL)) s |= 1
    if (this.onSurface(b.fR)) s |= 2
    for (const surf of this.surfaces()) {
      if (Math.abs(b.hy - surf.y) <= TOUCH && b.hx >= surf.x0 && b.hx <= surf.x1) s |= 4
    }
    if (this.onSurface(b.hL) && this.onSurface(b.hR)) s |= 8
    return s
  }

  stanceOf(): number {
    const g = this.g
    const sill = sillOf(g)
    const b = this.body
    let s = 0
    if (Math.abs(b.fL.y - g.floor) < 0.05 || Math.abs(b.fL.y - sill) < 0.05) s |= 1
    if (Math.abs(b.fR.y - g.floor) < 0.05 || Math.abs(b.fR.y - sill) < 0.05) s |= 2
    return s
  }

  private record() {
    if (this.act !== this.lastAct) {
      this.lastAct = this.act
      this.acts.push({ name: this.act, at: this.t })
    }
    const b = this.body
    const r = this.ring
    this.data.push(
      b.hx, b.hy, b.torso,
      b.fL.x, b.fL.y, b.fR.x, b.fR.y,
      b.hL.x, b.hL.y, b.hR.x, b.hR.y,
      b.sx, b.sy,
      r.x, r.y, r.rot, r.sx, r.sy,
      this.op, this.painted,
      r.mode === 'free' ? 1 : 0,
      this.supportOf(),
      this.air ? 1 : 0,
      this.stance,
      r.mode === 'floating' ? 1 : 0,
      /* The ring is the painting's until the painting starts to fade, and his
         from that instant. It is a step, not a fade, because the two are drawn at
         the same place: while the artwork's ring is fully opaque it covers the
         live one exactly, so the change is invisible, and the moment the artwork
         starts to go the live ring is already solid underneath it. Fading both
         would composite to roughly three-quarters alpha and the head would dim
         for half a second in the middle of the crossfade — which is the same
         class of fault as the head vanishing, just quieter. */
      r.mode === 'floating' ? (this.painted >= 1 ? 0 : 1) : 1,
    )
  }

  step(draw?: () => void) {
    if (draw) draw()
    for (let i = 0; i < 3; i += 1) this.ringStep(DT / 3)
    if (this.ring.mode === 'free') {
      const speed = Math.hypot(this.ring.vx, this.ring.vy)
      const stretch = Math.min(1.14, 1 + speed / 2400)
      this.ring.sx = stretch + this.ring.press * 0.36
      this.ring.sy = 2 - stretch - this.ring.press * 0.3
    } else {
      this.ring.sx = 1
      this.ring.sy = 1
    }
    this.t += DT
    this.acc += 1
    if (this.acc * FPS >= TICK) {
      this.acc = 0
      this.record()
    }
  }

  run(seconds: number, draw: (u: number) => void) {
    const n = Math.max(1, Math.round(seconds * TICK))
    for (let i = 0; i < n; i += 1) this.step(() => draw(n === 1 ? 1 : i / (n - 1)))
  }

  track(): Track {
    const count = this.data.length / COLS
    return {
      fps: FPS,
      duration: count > 1 ? (count - 1) / FPS : 0,
      data: new Float32Array(this.data),
      count,
      acts: this.acts,
    }
  }
}

/* ── the performance ────────────────────────────────────────────────────── */

const STRIDE = 9.0
const DUTY = 0.56

export function perform(s: Sim) {
  const g = s.g
  const open = openOf(g)
  const sill = sillOf(g)
  const floor = g.floor

  /* ── the poses he is made of ──
     Hands are offsets from the shoulder: negative y is above it. */

  const stand = (x: number, lean = 0, ground = floor): Pose => {
    const hip = { x, y: ground - HIP_H }
    return makePose(
      hip,
      4 + lean,
      { x: x - 3.8, y: ground },
      { x: x + 3.8, y: ground },
      { x: -ARM * 0.42, y: ARM * 0.82 },
      { x: ARM * 0.42, y: ARM * 0.82 },
    )
  }

  const sit = (x: number, edge: number, swing: number): Pose => {
    const k = Math.sin(swing)
    return makePose(
      { x, y: edge },
      -6,
      /* both feet forward of the edge he is sitting on: a body on a ledge hangs
         its legs off the *front* of it, and on this frame the front is also where
         the band is, so they have to be past it in x as well */
      { x: x + 2.4, y: edge + 9.6 + k * 1.8 },
      { x: x + 5.8, y: edge + 9.2 - k * 1.8 },
      /* his hands rest on the edge behind him: that is where a seated body puts
         them, and it is inside the arm's reach from a seated shoulder */
      { x: -ARM * 0.4, y: ARM * 0.66 },
      { x: -ARM * 0.29, y: ARM * 0.61 },
    )
  }

  /* ── the walk ──
     STRIDE and DUTY are the only gait numbers; the phase rate is derived from
     them, which is what makes a planted foot stay planted. */

  const gait = (
    speed: number,
    ground = floor,
    carry?: (p: Pose) => Pose,
    /** how fast the phase turns when he is not travelling */
    phaseRate = 2.4,
  ): Pose => {
    const dir = s.dir
    const rate = speed > 0 ? (speed * DUTY) / STRIDE : phaseRate
    s.phase = (s.phase + rate * DT) % 1
    /* The hip travels exactly as far as the stance foot's offset retreats, and
       both are computed from this one distance. Computing them from two separate
       rates is what let a planted foot slide whenever the speed changed. */
    const hipX = s.body.hx + dir * speed * DT
    const bob = 0.45 * Math.cos(4 * Math.PI * (s.phase - 0.05))
    const hip = { x: hipX, y: ground - HIP_H + bob }

    const foot = (i: number) => {
      const ph = (s.phase + i * 0.5) % 1
      /* The swing is symmetric about the middle of the stride, and it lands with
         the foot already at the surface: a foot that arrives still descending is
         a foot that is planted while it is moving, which is the slip the gate
         finds. `down` therefore starts at the exact frame the height is zero. */
      if (ph < DUTY) {
        return { p: { x: hipX + dir * STRIDE * (0.5 - ph / DUTY), y: ground }, down: true }
      }
      const u = (ph - DUTY) / (1 - DUTY)
      const lift = Math.sin(Math.PI * u) ** 2
      return {
        p: { x: hipX + dir * STRIDE * (-0.5 + smooth(u)), y: ground - lift * 3.4 },
        down: false,
      }
    }

    const a = foot(0)
    const b = foot(1)
    s.stance = (a.down ? 1 : 0) | (b.down ? 2 : 0)
    const sw = Math.sin(2 * Math.PI * s.phase)
    const p = makePose(
      hip,
      4 + Math.min(3, speed * 0.1) + Math.sin(4 * Math.PI * s.phase) * 1.1,
      a.p,
      b.p,
      { x: -dir * sw * ARM * 0.4 - 1.6, y: ARM * 0.68 },
      { x: dir * sw * ARM * 0.4 + 1.6, y: ARM * 0.68 },
    )
    return carry ? carry(p) : p
  }

  const face = (dir: number, ground = floor) => {
    if (dir === s.dir) return
    const from = s.body
    s.act = 'turn'
    s.run(0.46, (u) => {
      /* one foot pivots while the other steps around it, so a foot is always
         down: they are never lifted at the same time */
      const a = Math.sin(Math.PI * clamp(u / 0.5, 0, 1))
      const b = Math.sin(Math.PI * clamp((u - 0.45) / 0.55, 0, 1))
      const hip = { x: from.hx, y: ground - HIP_H + Math.sin(Math.PI * u) * 0.4 }
      s.body = makePose(
        hip,
        3,
        { x: from.hx - dir * 2.1, y: ground - (u < 0.5 ? a * 2.4 : 0) },
        { x: from.hx + dir * 2.4, y: ground - (u < 0.45 ? 0 : b * 2.4) },
        { x: -1.2, y: 7.4 },
        { x: 1.2, y: 7.4 },
      )
      s.stance = 0
    })
    s.dir = dir
    s.phase = 0
  }

  const walkTo = (
    target: number,
    speed = 23,
    opts: { ground?: number; carry?: (p: Pose) => Pose } = {},
  ) => {
    const ground = opts.ground ?? floor
    face(target > s.body.hx ? 1 : -1, ground)
    s.act = 'walk'
    let guard = 0
    /* One speed for the whole walk. Easing into the stop would mean changing the
       hip's rate while a foot is planted, and the no-slip rule is a rate identity:
       the phase must advance by exactly `hip travel · DUTY / STRIDE`, so a frame
       with two different speeds in it is a frame with a slipping foot. He arrives
       at the target at walking pace, and the step in place below is the stop. */
    while (Math.abs(target - s.body.hx) > 0.35 && guard < 120000) {
      s.step(() => {
        s.body = gait(speed, ground, opts.carry)
      })
      guard += 1
    }
    /* The step that ends a walk. The foot already on the floor does not move by
       a thousandth, and the one still in the air comes down beside it.

       This is authored as a step rather than by running the gait on with a
       decaying speed, because the gait's phase is a rate identity: a phase that
       keeps turning while the hip has stopped drags the planted foot across the
       surface, which is the slip gate 5 exists for. Everything is read from
       `planted`, never from the frame being built, so a clamp inside `makePose`
       cannot feed back into the next target and lift both feet at once. */
    s.act = 'settle'
    const planted = s.body
    const leftDown = (s.stance & 1) !== 0
    const rightDown = (s.stance & 2) !== 0
    const moving = leftDown ? 'R' : 'L'
    const from = moving === 'R' ? planted.fR : planted.fL
    let settleGuard = 0
    while ((!leftDown || !rightDown || Math.abs(from.y - ground) > 0.02) && settleGuard < 40) {
      s.step(() => {
        const e = smooth(Math.min(1, settleGuard / 20))
        const hip = { x: planted.hx, y: lerp(planted.hy, ground - HIP_H, e * 0.6) }
        const movingFoot = { x: from.x, y: lerp(from.y, ground, e) }
        s.body = makePose(
          hip,
          lerp(planted.torso, 4, e),
          moving === 'L' ? movingFoot : planted.fL,
          moving === 'R' ? movingFoot : planted.fR,
          { x: -ARM * 0.42, y: lerp(planted.hL.y - planted.hy, ARM * 0.82, e) },
          { x: ARM * 0.42, y: lerp(planted.hR.y - planted.hy, ARM * 0.82, e) },
        )
        s.stance = 3
      })
      settleGuard += 1
    }
    s.stance = 0
    s.act = 'stand'
    const settled = s.body
    s.run(0.14, (u) => {
      s.body = mix(settled, stand(settled.hx, 0, ground), smooth(u))
      s.stance = 0
    })
  }

  const idle = (seconds: number, lean = 0, ground = floor) => {
    s.act = 'idle'
    const t0 = s.t
    s.run(seconds, (u) => {
      const t = t0 + u * seconds
      const b = Math.sin(t * 1.7)
      const p = stand(s.body.hx, lean + b * 1.1, ground)
      s.body = { ...p, hy: p.hy + b * 0.2 }
      s.stance = 0
    })
  }

  /**
   * Sit down on an edge. Three stages, and each keeps a contact:
   *   1. he squats, both feet planted;
   *   2. his hip arrives on the edge;
   *   3. his legs swing over into the drop.
   * One tween for the whole thing is what made him drift.
   */
  const sitDown = (x: number, edge: number) => {
    const from = s.body
    const squat = makePose(
      { x, y: edge - 4.6 },
      22,
      { x: x - 2.8, y: edge },
      { x: x + 2.8, y: edge },
      { x: -4, y: 6.6 },
      { x: 4, y: 6.6 },
    )
    s.act = 'squat'
    s.run(0.52, (u) => {
      s.body = mix(from, squat, smooth(u))
      s.stance = 0
    })
    const seated = makePose(
      { x, y: edge },
      -3,
      /* knees already forward of the frame's face, so the seat is at the corner
         before the legs swing over it */
      { x: x + 3.2, y: edge },
      { x: x + 5.4, y: edge },
      { x: -3.4, y: 7.6 },
      { x: -2.4, y: 7.2 },
    )
    s.act = 'hip down'
    s.run(0.42, (u) => {
      s.body = mix(squat, seated, smooth(u))
      s.stance = 0
    })
    s.act = 'legs over'
    s.run(0.5, (u) => {
      s.body = mix(seated, sit(x, edge, 0), smooth(u))
      s.stance = 0
    })
  }

  /** the reverse: legs back under, feet planted, then push up */
  const standUp = (edge: number) => {
    const from = s.body
    const x = from.hx
    const seated = makePose(
      { x, y: edge },
      -3,
      { x: x + 3.2, y: edge },
      { x: x + 5.4, y: edge },
      { x: -3.4, y: 7.6 },
      { x: -2.4, y: 7.2 },
    )
    s.act = 'legs under'
    s.run(0.5, (u) => {
      s.body = mix(from, seated, smooth(u))
      s.stance = 0
    })
    const squat = makePose(
      { x, y: edge - 4.6 },
      22,
      { x: x - 2.8, y: edge },
      { x: x + 2.8, y: edge },
      { x: -4, y: 6.6 },
      { x: 4, y: 6.6 },
    )
    s.act = 'push up'
    s.run(0.56, (u) => {
      s.body = mix(seated, squat, smooth(u))
      s.stance = 0
    })
    s.run(0.5, (u) => {
      s.body = mix(squat, stand(x, 0, edge), smooth(u))
      s.stance = 0
    })
  }

  /** a real fall: gravity, growing speed, and a landing he absorbs */
  const fall = (opts: { vx?: number; vy?: number; ground?: number } = {}) => {
    const ground = opts.ground ?? floor
    const vx = opts.vx ?? 0
    let vy = opts.vy ?? 4
    let x = s.body.hx
    let y = s.body.hy
    s.act = 'fall'
    s.air = true
    s.stance = 0
    let n = 0
    while (y < ground - HIP_H && n < 900) {
      vy += GRAVITY * DT
      y += vy * DT
      x += vx * DT
      s.step(() => {
        s.body = makePose(
          { x, y },
          1,
          { x: x - 1.7, y: y + 11.8 },
          { x: x + 2, y: y + 11.4 },
          { x: -5.6, y: 1.4 },
          { x: 5.8, y: 0.8 },
        )
      })
      n += 1
    }
    s.air = false
    s.act = 'land'
    const landing = stand(x, 0, ground)
    s.run(0.1, () => {
      s.body = { ...landing, hy: ground - HIP_H + 2.6, sx: 1.28, sy: 0.72 }
      s.stance = 0
    })
    s.run(0.36, (u) => {
      s.body = mix(s.body, landing, smooth(u))
      s.stance = 0
    })
  }

  const waitForBall = (limit = 600) => {
    let n = 0
    while (!(s.ring.vy >= 0 && s.ring.y >= floor - RIG.ringR - 0.6) && n < limit) {
      s.step()
      n += 1
    }
  }

  /**
   * Strike the ball with the near foot, from contact. The foot is placed from
   * the ball's own position and the contact is asserted, so an edit that kicks
   * empty air fails here instead of on the live page.
   */
  const strike = (vy: number, vx: number) => {
    const base = s.body
    const near = { x: s.ring.x, y: floor }
    const leftSide = near.x < base.hx
    const posed = makePose(
      { x: base.hx, y: base.hy + 0.5 },
      base.torso + 4,
      leftSide ? near : base.fL,
      leftSide ? base.fR : near,
      { x: -4.4, y: 6.4 },
      { x: 4.6, y: 6.2 },
    )
    const foot = leftSide ? posed.fL : posed.fR
    if (Math.abs(foot.x - s.ring.x) > 1.4) {
      throw new Error(`strike without contact: foot ${foot.x.toFixed(1)} ball ${s.ring.x.toFixed(1)}`)
    }
    s.body = posed
    s.ring.mode = 'free'
    s.ring.vy = vy
    s.ring.vx = vx
    s.ring.press = 0.6
  }

  /* ── the extra things a bored body does ── */

  /** a hop: a short parabola off the bar and back onto it */
  const hop = (dx: number, height: number, ground = floor) => {
    const b = s.body
    const from = { x: b.hx, y: b.hy }
    const vy = -Math.sqrt(2 * GRAVITY * height)
    const flight = (-vy + Math.sqrt(vy * vy + 2 * GRAVITY * 0.001)) / GRAVITY
    const vx = dx / flight
    let y = from.y
    let x = from.x
    let v = vy
    s.act = 'hop'
    s.air = true
    s.stance = 0
    let n = 0
    while (n < 200) {
      v += GRAVITY * DT
      y += v * DT
      x += vx * DT
      if (y >= ground - HIP_H) break
      s.step(() => {
        s.body = makePose(
          { x, y },
          4,
          { x: x - 1.8, y: y + 11.6 },
          { x: x + 2, y: y + 11.2 },
          { x: -4.6, y: -3.4 },
          { x: 4.6, y: -3.2 },
        )
      })
      n += 1
    }
    s.air = false
    const landing = stand(x, 0, ground)
    s.act = 'land'
    s.run(0.09, () => {
      s.body = { ...landing, hy: ground - HIP_H + 1.8, sx: 1.2, sy: 0.82 }
      s.stance = 0
    })
    s.run(0.26, (u) => {
      s.body = mix(s.body, landing, smooth(u))
      s.stance = 0
    })
  }

  /** bounce the ball off the floor with one hand, `times` times */
  const handDribble = (times: number) => {
    const b = s.body
    const hand = { x: b.hx + 3.6, y: floor - HIP_H + 6.8 }
    const down = handTo(handTo(b, 'L', { x: b.hx - 4.2, y: b.hy + 1 }), 'R', hand)
    s.act = 'hand dribble'
    s.run(0.3, (u) => {
      s.body = mix(b, down, smooth(u))
    })
    s.handOver('held')
    s.run(0.2, () => {
      s.body = down
    })
    for (let i = 0; i < times; i += 1) {
      /* his hand pushes it down; the floor sends it back */
      s.ring.mode = 'free'
      s.ring.vy = Math.sqrt(2 * GRAVITY * (10 + i * 0.4))
      s.ring.vx = 0
      const raised = handTo(
        handTo(down, 'L', { x: b.hx - 4.2, y: b.hy + 1 }),
        'R',
        { x: hand.x, y: hand.y - 2.6 },
      )
      s.run(0.14, (u) => {
        s.body = mix(down, raised, smooth(u))
      })
      let guard = 0
      while (!(s.ring.vy < 0 && s.ring.y < floor - 14) && guard < 200) {
        s.step(() => {
          s.body = raised
        })
        guard += 1
      }
      /* the hand meets it where it is coming back to */
      let g2 = 0
      while (!(s.ring.vy > 0 && s.ring.y > hand.y + 1.2) && g2 < 200) {
        s.step(() => {
          s.body = raised
        })
        g2 += 1
      }
      s.handOver('held')
      s.run(0.16, (u) => {
        s.body = mix(raised, down, smooth(u))
      })
    }
    s.handOver('held')
  }

  /** lie down along the bar on his back, and look up at the page */
  const lieDown = (seconds: number) => {
    const from = s.body
    const x = from.hx
    const flat = makePose(
      { x, y: floor - 3.2 },
      -78,
      { x: x - 8.6, y: floor },
      { x: x - 6.2, y: floor },
      { x: -2.4, y: -3.2 },
      { x: 2.4, y: -3.4 },
    )
    s.act = 'lie down'
    s.run(0.8, (u) => {
      s.body = mix(from, flat, smooth(u))
      s.stance = 0
    })
    s.act = 'lie'
    s.look = 0
    const t0 = s.t
    s.run(seconds, (u) => {
      const t = t0 + u * seconds
      const b = Math.sin(t * 0.9)
      s.body = { ...flat, hy: flat.hy + b * 0.22, torso: flat.torso + b * 0.8 }
      s.look = Math.sin(t * 0.5) * 40
      s.stance = 0
    })
    s.act = 'get up'
    s.run(0.9, (u) => {
      /* roll onto his side, push up with one hand, and only then stand: an
         interpolation straight from lying to standing puts his hip through the
         floor */
      const push = makePose(
        { x, y: floor - 4.6 },
        26,
        { x: x - 4.2, y: floor },
        { x: x + 1.2, y: floor },
        { x: -5, y: 5.6 },
        { x: 2, y: 6.2 },
      )
      s.body = u < 0.55 ? mix(flat, push, smooth(u / 0.55)) : mix(push, stand(x, 2), smooth((u - 0.55) / 0.45))
      s.stance = 0
    })
  }

  /* ── 1 · the mark, whole ──
     He begins as the drawing, in the drawing's own pose, with the drawing's own
     ring parked exactly where the logo paints it. Nothing here is a choice:
     `MARK` is measured off the artwork, so the painted layer and the live figure
     are the same silhouette for as long as both are on screen, and his head does
     not arrive from anywhere. */
  s.act = 'mark'
  s.painted = 1
  s.op = 0
  const markPose = makePose(
    MARK.hip,
    MARK.torso,
    MARK.fL,
    MARK.fR,
    { x: MARK.hand.x - MARK.hip.x, y: MARK.hand.y - (MARK.hip.y - RIG.spine) },
    /* the far arm, tucked just behind the near one: a side view has one arm */
    { x: MARK.hand.x - MARK.hip.x + 0.7, y: MARK.hand.y - (MARK.hip.y - RIG.spine) + 0.6 },
  )
  s.body = markPose
  s.parkRing(MARK.ring.x, MARK.ring.y)
  s.run(MARK_HOLD, () => {
    s.body = markPose
  })

  /* ── 2 · the drawing comes alive ──
     Same pose, same place: the only thing that changes is which layer draws him.
     A crossfade between two different poses is what made him seem to jump, and a
     second ring appearing beside the painted one is what made it look like two of
     him. */
  s.act = 'alive'
  s.run(0.55, (u) => {
    const e = smooth(u)
    s.painted = 1 - e
    s.op = e
    s.body = markPose
  })
  s.painted = 0
  s.op = 1

  const homeX = MARK.hip.x

  /* ── 3 · he notices he is missing his head, and puts it on ──
     The logo draws a headless walker with its ring beside it. Rather than ignore
     that, the piece starts from it: he looks at it, picks it up, and puts it on.
     It is the one gesture that explains the mark's own composition, and it earns
     the head he wears for the rest of the performance. */
  s.act = 'notice his head'
  s.look = 74
  s.run(1.0, () => {
    s.body = markPose
  })
  {
    const base = s.body
    const at = { x: MARK.ring.x, y: MARK.ring.y }
    const sh = shoulderOf({ x: base.hx, y: base.hy }, base.torso)

    /* Reaching is a two-hand move, so both hands have to arrive: the far one is
       solved first and the near one is placed from where the far one landed,
       rather than each arm being aimed at the same point from opposite sides. An
       independently-aimed pair folds both elbows into the chest, which is what a
       clamped target looks like.

       The head is 11 units from his shoulder here, so the reach is nearly
       straight; `handAt` trims it to HAND_MAX and the arm keeps a bend. */
    const near = { x: at.x - 0.9, y: at.y + 1.1 }
    const far = { x: at.x - 5.2, y: at.y + 2.2 }
    s.act = 'pick it up'
    const leanIn = makePose(
      { x: base.hx + 1.4, y: base.hy + 0.6 },
      base.torso - 4,
      { x: base.hx - 1.4, y: sill },
      { x: base.hx + 3.4, y: sill },
      { x: far.x - sh.x, y: far.y - sh.y },
      { x: near.x - sh.x, y: near.y - sh.y },
    )
    s.run(0.62, (u) => {
      s.body = mix(base, leanIn, smooth(u))
    })
    s.handOver('held')

    /* up to the chest, then onto the neck: two moves, because lifting a head and
       putting it on are two moves */
    const chest = makePose(
      { x: base.hx + 0.6, y: sill - HIP_H },
      2,
      { x: base.hx - 2.6, y: sill },
      { x: base.hx + 4, y: sill },
      { x: -ARM * 0.3, y: ARM * 0.44 },
      { x: ARM * 0.3, y: ARM * 0.4 },
    )
    s.act = 'lift it'
    s.run(0.62, (u) => {
      s.body = mix(leanIn, chest, smooth(u))
    })
    s.act = 'put it on'
    const wearing = stand(base.hx, 1, sill)
    const above = makePose(
      { x: wearing.hx, y: wearing.hy },
      wearing.torso,
      wearing.fL,
      wearing.fR,
      { x: -ARM * 0.16, y: -ARM * 0.34 },
      { x: ARM * 0.16, y: -ARM * 0.3 },
    )
    s.run(0.34, (u) => {
      s.body = mix(chest, above, smooth(u))
    })
    s.handOver('worn')
    s.run(0.3, (u) => {
      s.body = mix(above, wearing, smooth(u))
    })
    s.look = 0
  }

  /* ── 4 · he looks around the picture he was drawn in ── */
  s.act = 'look around'
  s.look = 32
  idle(1.1, 1, sill)
  s.look = -36
  idle(1.0, -2, sill)
  s.look = 70
  idle(0.9, 4, sill)

  /* ── 5 · to the bottom edge of the sill ──
     Not the corner. He leaves through the face of the frame, straight down, so
     the exit reads as stepping out of the picture he is drawn in rather than as
     sliding off the side of a badge. The corner is where the previous build sent
     him, and it is why the exit did not look like it came from the box. */
  /* The doorway is the sill, a hip's width inside its inner corner: far enough in
     that his hip is genuinely on the ledge, and near enough that the legs `sit`
     swings forward of it land outside the opening in x, which is what puts them in
     front of the frame rather than through its band. */
  const doorway = open.x1 - 2.2
  walkTo(doorway, 9, { ground: sill })
  s.act = 'sill edge'
  s.look = 88
  idle(1.1, 6, sill)

  /* ── 6 · he sits on the sill he was drawn on, legs over the face of the frame.
     This is the moment the picture empties: he is out in front of it, so the
     opening behind him is a hole in the logo and not a silhouette. ── */
  /* The seat is on the sill but the legs hang over the *face* of the frame, which
     is drawn in front of the opening. Sitting inside the opening's x range with
     his legs below the sill would put them through the band, so the doorway is at
     the sill's inner corner and his legs swing out past the frame's edge. */
  s.act = 'sit sill'
  sitDown(doorway, sill)
  s.look = 88
  s.run(3.6, (t) => {
    s.body = sit(doorway, sill, t * 4.2)
    s.stance = 0
  })

  /* ── 7 · he drops off his own sill, down the face of the frame ──
     Straight down and slightly out, past the corner of the band rather than
     through it: he is already at the opening's edge, so the fall is clear of the
     wall and he lands on the bar he was drawn above.

     Note what is not here: hanging from the sill. The sill is 27 above the bar
     and his shoulder is 12.8 above his hip, so a body hanging would put its feet
     through the bar. He pushes off instead, which is what a person does from a
     ledge a little over their own height. */
  s.act = 'push off'
  {
    const pushL = { x: doorway - 2.8, y: sill }
    const pushR = { x: doorway - 0.4, y: sill }
    const lean = handTo(handTo(sit(doorway, sill, 0), 'L', pushL), 'R', pushR)
    s.run(0.4, (u) => {
      s.body = mix(s.body, lean, smooth(u))
      s.stance = 0
    })
    s.act = 'let go'
    const tipped = sit(doorway + 0.3, sill, 0.4)
    s.run(0.2, (u) => {
      s.body = mix(lean, tipped, u)
      s.stance = 0
    })
    /* down the front of the frame, onto the bar below it */
    fall({ vx: 0.8, vy: 2 })
  }

  /* ── 7 · he takes in the bar ── */
  s.act = 'first look'
  s.look = -60
  idle(1.8, -4)
  s.look = 28
  idle(1.2, 3)

  /* ── 8 · a short walk, the way a person crosses a room ── */
  const near = s.body.hx + 84
  walkTo(near, 21)

  /* ── 9 · he looks at the page under his feet ── */
  s.act = 'look below'
  s.look = 108
  idle(2.4, 7)

  /* ── 10 · a long sit on the bar's edge, legs over the page ── */
  s.act = 'sit bar'
  sitDown(s.body.hx, floor)
  s.look = 62
  s.run(13.0, (t) => {
    s.body = sit(s.body.hx, floor, t * 2.2)
    s.look = t < 3.2 ? 62 : 62 + Math.sin((t - 3.2) * 0.5) * 32
    s.stance = 0
  })

  /* ── 11 · up, and a stretch ── */
  s.act = 'stand up'
  standUp(floor)
  {
    const x = s.body.hx
    const tall = makePose(
      { x, y: floor - HIP_H + 0.3 },
      -5,
      { x: x - 1.9, y: floor },
      { x: x + 1.9, y: floor },
      { x: -3, y: -7.6 },
      { x: 3, y: -7.6 },
    )
    s.run(0.85, (u) => {
      s.body = mix(stand(x, 1), tall, Math.sin(Math.PI * smooth(u)))
      s.stance = 0
    })
    idle(0.7, 2)
  }

  /* ── 12 · a hop along the bar, because he can ── */
  hop(26, 5)
  idle(0.6, 1)
  hop(22, 4)
  idle(1.0, 0)

  /* ── 13 · he lies down across the bar and looks up ── */
  lieDown(5.4)

  /* ── 14 · up again, and he bounces the ball on one hand ── */
  handDribble(4)
  walkTo(s.body.hx + 46, 20)
  s.look = 12
  idle(1.6, 2)

  s.act = 'head off'
  {
    const base = s.body
    const at = { x: s.ring.x, y: s.ring.y }
    const up = handTo(handTo(base, 'L', { x: at.x - 1.4, y: at.y + 0.4 }), 'R', {
      x: at.x + 1.4,
      y: at.y + 0.4,
    })
    s.run(0.46, (u) => {
      s.body = mix(base, up, smooth(u))
    })
    s.handOver('held')
    s.look = 0
    const down = makePose(
      { x: base.hx, y: base.hy },
      5,
      base.fL,
      base.fR,
      { x: -1.6, y: 6.4 },
      { x: 1.6, y: 6.4 },
    )
    s.run(0.6, (u) => {
      s.body = mix(up, down, smooth(u))
    })
    s.run(0.45, () => {
      s.body = down
    })
  }

  /* ── 15 · toss and catch, three times ──
     Gravity owns the ring between his hands and the catch is a real contact:
     his hands travel to where the ball is, never to where it was scripted. */
  s.act = 'toss'
  for (let i = 0; i < 3; i += 1) {
    const base = s.body
    const chest = { x: (base.hL.x + base.hR.x) / 2, y: (base.hL.y + base.hR.y) / 2 }
    s.ring.mode = 'free'
    s.ring.x = chest.x
    s.ring.y = chest.y
    s.ring.vx = 0
    s.ring.vy = -Math.sqrt(2 * GRAVITY * (12 + i * 2.4))
    const openHands = makePose(
      { x: base.hx, y: base.hy },
      1,
      base.fL,
      base.fR,
      { x: -3.4, y: 6.6 },
      { x: 3.4, y: 6.6 },
    )
    s.run(0.26, (u) => {
      s.body = mix(base, openHands, smooth(u))
    })
    let guard = 0
    while (!(s.ring.vy > 0 && s.ring.y > chest.y - 1.8) && guard < 400) {
      s.step(() => {
        s.body = openHands
      })
      guard += 1
    }
    const at = { x: s.ring.x, y: s.ring.y }
    const closed = handTo(handTo(openHands, 'L', { x: at.x - 1.2, y: at.y }), 'R', {
      x: at.x + 1.2,
      y: at.y,
    })
    s.run(0.14, (u) => {
      s.body = mix(openHands, closed, smooth(u))
    })
    s.handOver('held')
    s.run(0.34, (u) => {
      s.body = mix(
        closed,
        makePose(
          { x: base.hx, y: base.hy },
          4,
          base.fL,
          base.fR,
          { x: -1.8, y: 7 },
          { x: 1.8, y: 7 },
        ),
        smooth(u),
      )
    })
  }

  /* ── 16 · down to his foot ── */
  s.act = 'to foot'
  {
    const base = s.body
    s.ring.mode = 'free'
    s.ring.vx = 4
    s.ring.vy = 18
    const down = makePose(
      { x: base.hx + 1.6, y: floor - HIP_H },
      8,
      { x: base.hx - 1.6, y: floor },
      { x: base.hx + 3.6, y: floor },
      { x: -4.4, y: 6.6 },
      { x: 4.4, y: 6.4 },
    )
    s.run(0.36, (u) => {
      s.body = mix(base, down, smooth(u))
    })
    waitForBall()
  }

  /* ── 17 · the dribble, standing still: five real strikes ── */
  s.act = 'dribble'
  for (let i = 0; i < 5; i += 1) {
    waitForBall()
    const wind = makePose(
      { x: s.ring.x - 1.2, y: floor - HIP_H },
      2,
      { x: s.ring.x - 3.2, y: floor },
      { x: s.ring.x - 1.4, y: floor - 3.2 },
      { x: -4.2, y: 6.6 },
      { x: 4.2, y: 6.6 },
    )
    s.run(0.22, (u) => {
      s.body = mix(s.body, wind, smooth(u))
    })
    const swing = makePose(
      { x: s.ring.x - 1.4, y: floor - HIP_H + 0.5 },
      12,
      { x: s.ring.x - 3.2, y: floor },
      { x: s.ring.x, y: floor },
      { x: -4.4, y: 6.4 },
      { x: 4.6, y: 6.2 },
    )
    s.run(0.15, (u) => {
      s.body = mix(wind, swing, smooth(u))
    })
    strike(-Math.sqrt(2 * GRAVITY * (11 + i * 0.85)), 3 - i * 1.4)
    s.run(0.22, (u) => {
      s.body = mix(swing, wind, smooth(u))
    })
  }

  /* ── 18 · dribbling while he walks: the body leads, the ball follows ── */
  s.act = 'dribble walk'
  {
    const stop = s.body.hx + 78
    let guard = 0
    s.ring.vx = 0
    while (s.body.hx < stop && guard < 14000) {
      /* keep the gait's own arm swing. Substituting two fixed offsets here froze
         both arms at half their reach for the whole length of the walk, which
         reads as two stumps held out in front of him. He is dribbling with his
         feet; his arms are still walking. */
      const base = gait(17)
      s.body = base
      if (
        s.ring.mode === 'free' &&
        s.ring.vy > 0 &&
        s.ring.y > floor - 12 &&
        Math.abs(s.ring.x - (base.hx + 3.4)) < 6.5
      ) {
        s.ring.vy = -Math.sqrt(2 * GRAVITY * 10.5)
        s.ring.vx = 13 + s.dir * 11
        s.ring.press = 0.5
      }
      s.step()
      guard += 1
    }
    s.stance = 0
    s.act = 'settle'
    const from = s.body
    s.run(0.4, (u) => {
      s.body = mix(from, stand(from.hx, 2), smooth(u))
      s.stance = 0
    })
  }

  /* ── 19 · the big kick ──
     He walks to the ball first.

     The ball has been pushed ahead of him by the dribble, and it can be thirty or
     forty units away, so the wind-up used to author his hip at `ball - 9` and let
     one interpolation carry him there: a body sliding sideways across the bar
     without a step, which is exactly the fault the gait gate cannot see because it
     is a tween rather than a walk. So the approach is a walk, and only the wind-up
     itself is a pose. */
  s.act = 'big kick'
  {
    waitForBall()
    const beside = s.ring.x
    /* stand where the kicking leg can reach the ball: a stride behind it */
    walkTo(beside - 6.2, 20)
    const wind = makePose(
      { x: beside - 7.4, y: floor - HIP_H + 1 },
      8,
      { x: beside - 10.4, y: floor },
      { x: beside - 3.4, y: floor - 1.6 },
      { x: -ARM * 0.38, y: ARM * 0.48 },
      { x: ARM * 0.38, y: ARM * 0.46 },
    )
    s.act = 'big kick'
    s.run(0.34, (u) => {
      s.body = mix(s.body, wind, smooth(u))
    })
    const swing = makePose(
      { x: beside - 2.4, y: floor - HIP_H + 0.4 },
      15,
      { x: beside - 5.4, y: floor },
      { x: beside, y: floor },
      { x: -ARM * 0.34, y: ARM * 0.5 },
      { x: ARM * 0.37, y: ARM * 0.49 },
    )
    s.act = 'big kick'
    s.run(0.17, (u) => {
      s.body = mix(wind, swing, smooth(u))
    })
    strike(-Math.sqrt(2 * GRAVITY * 15), 128)
    s.run(0.3, (u) => {
      s.body = mix(swing, wind, smooth(u))
    })
  }

  /* ── 20 · he watches it go: the longest hold in the piece ── */
  s.act = 'watch it go'
  {
    const x = s.body.hx
    let guard = 0
    while (guard < 420) {
      s.step(() => {
        const base = stand(x, 7)
        if (s.ring.mode === 'free') {
          s.look = (Math.atan2(s.ring.y - base.hy, s.ring.x - base.hx) * 180) / Math.PI + 90
        }
        s.body = base
      })
      guard += 1
    }
  }

  /* ── 21 · fetch it, then walk home carrying it ── */
  s.act = 'fetch'
  {
    const target = clamp(s.ring.x - 3.4, g.x0 + 5, g.x1 - 5)
    walkTo(target, 22)
    const base = s.body
    const at = { x: s.ring.x, y: s.ring.y }
    s.run(0.46, (u) => {
      const bowed = makePose(
        { x: base.hx, y: base.hy + 3.4 },
        24,
        base.fL,
        base.fR,
        { x: -1.4, y: 6.4 },
        { x: 1.4, y: 6.4 },
      )
      s.body = mix(base, handTo(handTo(bowed, 'L', { x: at.x - 1.3, y: at.y }), 'R', {
        x: at.x + 1.3,
        y: at.y,
      }), smooth(u))
    })
    s.handOver('held')
    s.run(0.44, (u) => {
      s.body = mix(s.body, stand(base.hx, 4), smooth(u))
    })
  }

  s.act = 'carry home'
  {
    const carry = (p: Pose): Pose => {
      const sh = shoulderOf({ x: p.hx, y: p.hy }, p.torso)
      return handTo(
        handTo(p, 'L', { x: sh.x - 1.1, y: sh.y + 5.4 }),
        'R',
        { x: sh.x + 2.6, y: sh.y + 4.8 },
      )
    }
    walkTo(open.x1 + 4.5, 21, { carry })
  }

  /* ── 22 · a sit at the foot of his own box ── */
  s.act = 'sit home'
  sitDown(s.body.hx, floor)
  s.look = 78
  s.run(3.0, (t) => {
    s.body = sit(s.body.hx, floor, t * 2.1)
    s.stance = 0
  })

  /* ── 23 · he puts his head back on ── */
  s.act = 'head on'
  {
    const base = s.body
    s.handOver('held')
    const up = makePose(
      { x: base.hx, y: base.hy },
      -4,
      base.fL,
      base.fR,
      { x: 3.6, y: -3.6 },
      { x: 6.2, y: -2.8 },
    )
    s.run(0.64, (u) => {
      s.body = mix(base, up, smooth(u))
      s.stance = 0
    })
    s.handOver('worn')
    s.look = 0
    s.run(0.62, (u) => {
      s.body = mix(up, sit(s.body.hx, floor, 0), smooth(u))
      s.stance = 0
    })
  }

  /* ── 24 · up, and planted under his box ── */
  s.act = 'home'
  standUp(floor)

  /* ── 25 · the climb home ──
     The sill is 26.95 above the bar and his hands reach 7.8 from a standing
     shoulder, which is 27.05 above the bar — so he can just take hold of it.
     From there he does what anyone does with a chest-high ledge: pulls until his
     chest is level, puts a foot on it, and stands up on that leg.

     Note what is not in here: pulling his hips above his hands. His spine is 8.4
     and his arm 9.6, so that is not a thing a body can do, and any animation
     that shows it is lying. */
  s.act = 'climb'
  {
    const gripX = open.x1 - 4.6
    const gripL = { x: gripX - 1.1, y: sill }
    const gripR = { x: gripX + 1.1, y: sill }
    const under = stand(gripX + 0.2, 0)
    s.run(0.75, (u) => {
      s.body = mix(s.body, under, smooth(u))
      s.stance = 0
    })

    const grab = handTo(handTo(under, 'L', gripL), 'R', gripR)
    s.run(0.62, (u) => {
      s.body = mix(under, grab, smooth(u))
      s.stance = 0
    })
    s.run(0.24, () => {
      s.body = grab
      s.stance = 0
    })

    const pull = handTo(
      handTo(
        makePose(
          { x: gripX, y: sill + 2.6 },
          14,
          { x: gripX - 1.4, y: sill + 12.4 },
          { x: gripX + 1.6, y: sill + 12.8 },
          { x: 0, y: 0 },
          { x: 0, y: 0 },
        ),
        'L',
        gripL,
      ),
      'R',
      gripR,
    )
    s.run(0.9, (u) => {
      s.body = mix(grab, pull, smooth(u))
      s.stance = 0
    })

    /* the foot comes up OUTSIDE the frame's edge, clear of the band, and lands on
       the sill: a knee that swings up inside the opening would put the shin
       through the picture's wall */
    /* The trailing leg comes up on the OUTSIDE of the frame's edge. Swinging the
       knee up inside the opening would drag the shin through the band — the
       picture's own wall — for as long as the move takes, which is the one place
       in the piece where a limb spends real time inside the frame's material. */
    const foot = handTo(
      handTo(
        makePose(
          { x: gripX + 0.2, y: sill + 1.4 },
          24,
          { x: open.x1 + 1.2, y: sill + 8.2 },
          { x: open.x1 + 0.4, y: sill - 0.4 },
          { x: 0, y: 0 },
          { x: 0, y: 0 },
        ),
        'L',
        gripL,
      ),
      'R',
      gripR,
    )
    s.run(0.6, (u) => {
      s.body = mix(pull, foot, smooth(u))
      s.stance = 0
    })

    /* He brings the trailing leg over the TOP of the sill and plants it there,
       rather than swinging it back down through the frame's face: the knee stays
       out in front and the foot lands on the ledge, which is how a body gets its
       second foot up onto a wall it has just pulled its chest over. */
    const gather = makePose(
      { x: gripX + 0.4, y: sill + 1.8 },
      20,
      { x: open.x1 + 0.6, y: sill + 6.4 },
      { x: gripX + 0.6, y: sill },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    )
    s.run(0.35, (u) => {
      s.body = mix(foot, handTo(handTo(gather, 'L', gripL), 'R', gripR), smooth(u))
      s.stance = 0
    })

    const press = makePose(
      { x: gripX - 4.6, y: sill - 4.6 },
      22,
      { x: gripX - 6.6, y: sill },
      { x: gripX - 2, y: sill },
      { x: -4.4, y: 6.2 },
      { x: 0.4, y: 6.4 },
    )
    s.run(0.62, (u) => {
      s.body = mix(s.body, press, smooth(u))
      s.stance = 0
    })
    s.run(0.55, (u) => {
      s.body = mix(press, stand(gripX - 5.6, 0, sill), smooth(u))
      s.stance = 0
    })
    /* He is on the sill now, a stride short of where the picture wants him. That
       last stride is a walk: a tween would slide him the distance without moving
       his feet, which is the same fault as the kick's approach. */
    walkTo(homeX, 8, { ground: sill })
  }

  /* ── 26 · home, and the picture closes over him ── */
  s.act = 'settle in'
  s.look = -24
  {
    /* he crosses the last of the picture on his feet, not on a tween */
    walkTo(homeX, 8, { ground: sill })
    s.look = 0
    s.run(1.6, () => {
      s.body = stand(homeX, 0, sill)
      s.stance = 0
    })
  }

  /* ── the picture closes over him, the way it opened ──
     He ends where he began: headless, in the drawing's pose, with the ring set
     down exactly where the logo paints it. The head goes back to the mark's spot
     before the crossfade, never during it, so the ring is never seen travelling
     while the painted layer is on screen. */
  s.act = 'set it down'
  {
    const base = s.body
    const at = { x: MARK.ring.x, y: MARK.ring.y }
    /* it is on his neck now: he takes it off, holds it, and puts it where the
       drawing keeps it */
    s.handOver('held')
    const hold = handTo(
      handTo(stand(base.hx, 2, sill), 'R', { x: base.hx + 3.4, y: sill - HIP_H - RIG.spine + 5.2 }),
      'L',
      { x: base.hx + 1.2, y: sill - HIP_H - RIG.spine + 6.2 },
    )
    s.run(0.55, (u) => {
      s.body = mix(base, hold, smooth(u))
    })
    const place = handTo(
      handTo(stand(base.hx, 4, sill), 'R', { x: at.x - 2.6, y: at.y + 2.2 }),
      'L',
      { x: at.x - 5.6, y: at.y + 3.4 },
    )
    s.run(0.7, (u) => {
      s.body = mix(hold, place, smooth(u))
    })
    /* he lets go: from here the ring is the drawing's, not his */
    s.parkRing(MARK.ring.x, MARK.ring.y)
    s.run(0.4, (u) => {
      s.body = mix(place, stand(base.hx, 1, sill), smooth(u))
      s.stance = 0
    })
  }

  s.act = 'toward the mark'
  {
    const from = s.body
    s.run(1.0, (u) => {
      s.body = mix(from, markPose, smooth(u))
      s.stance = 0
    })
  }

  s.act = 'logo again'
  s.run(1.5, (u) => {
    const e = smooth(u)
    s.body = markPose
    s.painted = e
    s.op = 1 - e
    s.stance = 0
  })
  s.painted = 1
  s.op = 0

  s.act = 'hold'
  s.run(1.2, () => {
    s.body = markPose
    s.stance = 0
  })
}

export function bake(g: Geo): Track {
  const s = new Sim(g)
  perform(s)
  return s.track()
}

/* ── sampling ───────────────────────────────────────────────────────────── */

const scratch = new Float32Array(COLS)

export function sample(track: Track, time: number): { f: Float32Array; act: string } {
  const t = clamp(time, 0, track.duration)
  const x = t * track.fps
  const i = Math.min(track.count - 1, Math.floor(x))
  const j = Math.min(track.count - 1, i + 1)
  const u = x - i
  const a = i * COLS
  const b = j * COLS
  for (let k = 0; k < COLS; k += 1) {
    scratch[k] = track.data[a + k] + (track.data[b + k] - track.data[a + k]) * u
  }
  let name = track.acts.length ? track.acts[0].name : ''
  for (const entry of track.acts) if (entry.at <= t + 0.001) name = entry.name
  return { f: scratch, act: name }
}
