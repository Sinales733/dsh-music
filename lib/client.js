window.__ModuleLoader__.load({
	id: "dsh-whale-music",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// The browser half of the "dshMusic" Remote: a hand-written equivalent of what dsh-typert-generator emits
		// (createTypertRemoteInfo from @deepseek-ai/dsh-typert-protocol/remote-info, condensed), mounted with
		// ctx.remote.$mount(). Stream items and results are plain JSON, so the result codecs only accept anything.
		const zod = require('zod');

		const PKG = 'dsh-whale-music';
		const anyResult = (endpoint, description) => ({ mode: 'strict', typeSymbol: `${PKG}#${endpoint}:result`, create: () => zod.z.unknown(), description, jsonSchema: {} });
		const stringParam = (endpoint, name, description) => {
		  const codec = { mode: 'strict', typeSymbol: `${PKG}#${endpoint}:${name}`, create: () => zod.z.string(), jsonSchema: { type: 'string' } };
		  return { name, description, source: 'json', codec, strictCodec: codec };
		};

		const SPEC = {
		  package: PKG,
		  methods: {
		    'dshMusic/watch': {
		      service: 'dshMusic', description: 'Now playing, lyrics and volume state, replayed on open and then live.',
		      mode: 'stream', invocation: { kind: 'direct' }, parameters: [], cancellation: { parameter: 'signal' },
		      result: anyResult('dshMusic/watch', 'state and lyrics events'),
		    },
		    'dshMusic/command': {
		      service: 'dshMusic', description: 'AI state changes and player controls.',
		      invocation: { kind: 'direct' }, parameters: [stringParam('dshMusic/command', 'action', 'ai-busy, ai-idle, play, pause, toggle, next, prev, duck or unduck')],
		      cancellation: { parameter: 'signal' },
		      result: anyResult('dshMusic/command', 'whether the action was understood'),
		    },
		  },
		};

		class NamedInput {
		  constructor(parameters, strict) { this.parameters = parameters; this.strict = strict; }
		  codec(p) { return this.strict ? p.strictCodec : p.codec; }
		  create = () => (this.schema ??= zod.z.strictObject(Object.fromEntries(this.parameters.map((p) => [p.wire, this.codec(p).create().nonoptional()]))));
		  get jsonSchema() {
		    return { type: 'object', properties: Object.fromEntries(this.parameters.map((p) => [p.wire, { ...this.codec(p).jsonSchema, description: p.description }])), required: this.parameters.map((p) => p.wire), additionalProperties: false };
		  }
		}

		class RemoteInfo {
		  constructor(spec) { this.spec = spec; }
		  get package() { return this.spec.package; }
		  get descriptors() { return this.resolve().descriptors; }
		  get methods() { return this.resolve().methods; }
		  resolve() {
		    if (this.index) return this.index;
		    const descriptors = [], methods = Object.create(null);
		    for (const [endpoint, def] of Object.entries(this.spec.methods)) {
		      const cut = endpoint.indexOf('/');
		      const namespace = endpoint.slice(0, cut), method = endpoint.slice(cut + 1);
		      const parameters = def.parameters.map((p) => ({ ...p, wire: p.wire ?? p.name }));
		      const d = { ...def, id: `${this.spec.package}#${endpoint}`, namespace, method, parameters };
		      const inputs = [];
		      methods[endpoint] = Object.assign(d, {
		        input: (o) => (inputs[o?.strict === true ? 1 : 0] ??= new NamedInput(parameters, o?.strict === true)),
		        invoke(remote, input, signal) {
		          const values = parameters.map((p) => input[p.wire]);
		          if (def.cancellation) values.push(signal);
		          const receiver = Reflect.get(remote, namespace);
		          return Reflect.get(receiver, method).apply(receiver, values);
		        },
		      });
		      descriptors.push(d);
		    }
		    return (this.index = { descriptors, methods });
		  }
		}

		const MUSIC_REMOTE = new RemoteInfo(SPEC);

		// Flowing cover background, after the Apple Music-inspired material in Lyricify-Backgrounds (Apache-2.0,
		// AppleMusicIosBackground.hlsl): three copies of the cover turning at their own pace (120 s, 70 s, 90 s), the third
		// riding on the first, blurred together into soft colour fields. Drawn small with Canvas 2D and stretched by CSS, so
		// it costs little; the page tints it toward its own background colour so it follows the light or dark theme.
		//
		// createBackdrop(canvas, { time }) -> { setCover(url, onReady), setPlaying(bool), setSpeed(x), pulse(strength), resize(),
		//   time(), dispose() }
		//   onReady: called once the new cover is drawn (so the layer can start showing with colour already on it)
		//   time / time(): where the flow is, to carry it over to a new instance (the plugin reloading) without a jump
		// The flow eases to a stop when the music pauses and back up when it plays, like a turntable.
		function createBackdrop(canvas, { fps = 20, time: startTime } = {}) {
		  const LAYERS = [                                  // scale, translation (view units), turn period (s), rides layer 0
		    { s: 1.4, x: 0, y: 0, period: 120, child: false },
		    { s: 0.7, x: -0.25, y: 0.15, period: 70, child: false },
		    { s: 0.7, x: 0.7, y: 0.7, period: 90, child: true },
		  ];
		  const BASE = 112;                                 // drawing size of the short side, in pixels
		  const work = document.createElement('canvas');    // sharp layers, with a margin so the blur has no dark rim
		  const out = canvas.getContext('2d', { alpha: false });
		  const wctx = work.getContext('2d');
		  let cur = null, prev = null, mixStart = 0, raf = 0, last = 0, time = startTime ?? Math.random() * 600, speed = 1, surge = 0, W = 0, H = 0, pad = 0;
		  let flowTo = 0, flow = 0;                         // the flow's pace, easing toward flowTo (1 playing, 0 paused)
		  const MIX_MS = 1200, FLOW_TAU = 0.3;              // about a second to stop or get going

		  function resize() {
		    const r = canvas.getBoundingClientRect();
		    const ratio = r.width && r.height ? r.width / r.height : 1;
		    W = ratio >= 1 ? Math.round(BASE * ratio) : BASE;
		    H = ratio >= 1 ? BASE : Math.round(BASE / ratio);
		    pad = Math.round(Math.min(W, H) * 0.25);
		    // setting a canvas's size wipes it: leave one that is already right (taken over from the instance before this
		    // one, it keeps its picture until this one has drawn)
		    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
		    work.width = W + pad * 2; work.height = H + pad * 2;
		    draw();
		  }

		  function layers(img, alpha) {
		    const cx = work.width / 2, cy = work.height / 2, u = Math.max(W, H) / 2;
		    wctx.globalAlpha = alpha;
		    // Fill: the cover stretched over everything, so gaps between the turning copies are its own colours.
		    wctx.setTransform(1, 0, 0, 1, 0, 0);
		    wctx.drawImage(img, 0, 0, work.width, work.height);
		    const a0 = (time * 2 * Math.PI) / LAYERS[0].period;
		    for (const L of LAYERS) {
		      const a = (time * 2 * Math.PI) / L.period;
		      wctx.setTransform(1, 0, 0, 1, cx, cy);
		      if (L.child) wctx.rotate(-a0);
		      wctx.translate(L.x * u, -L.y * u);
		      wctx.scale(L.s, L.s);
		      wctx.rotate(-a);
		      wctx.drawImage(img, -u, -u, 2 * u, 2 * u);
		    }
		  }

		  function draw() {
		    if (!W || !cur) return;                         // nothing until a cover is in (no grey first frame)
		    wctx.setTransform(1, 0, 0, 1, 0, 0);
		    wctx.globalAlpha = 1;
		    wctx.fillStyle = '#808080';
		    wctx.fillRect(0, 0, work.width, work.height);
		    const mix = cur ? Math.min(1, (performance.now() - mixStart) / MIX_MS) : 0;
		    if (prev && mix < 1) layers(prev, 1);
		    if (cur) layers(cur, prev && mix < 1 ? mix * mix * (3 - 2 * mix) : 1);
		    out.filter = `blur(${Math.round(Math.min(W, H) * 0.12)}px) saturate(1.35)`;
		    out.drawImage(work, -pad, -pad);
		    out.filter = 'none';
		    if (prev && mix >= 1) prev = null;
		  }

		  function frame(now) {
		    raf = 0;
		    if (now - last >= 1000 / fps) {
		      const dt = last ? Math.min(now - last, 200) / 1000 : 0;
		      surge *= Math.exp(-dt / 0.22);
		      flow += (flowTo - flow) * (1 - Math.exp(-dt / FLOW_TAU));
		      if (Math.abs(flowTo - flow) < 0.002) flow = flowTo;
		      time += dt * speed * flow * (1 + 14 * surge);
		      last = now;
		      draw();
		    }
		    if (flow || flowTo || prev) raf = requestAnimationFrame(frame);
		    else last = 0;
		  }
		  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };

		  function setCover(url, onReady) {
		    if (!url) return;
		    const img = new Image();
		    img.onload = () => { prev = cur; cur = img; mixStart = performance.now(); draw(); onReady?.(); kick(); };
		    img.src = url;
		  }
		  function setPlaying(on) { flowTo = on ? 1 : 0; kick(); }
		  function setSpeed(x) { speed = x; }
		  // A kick in the music: the flow rushes forward for a moment and settles again (strength 0..1).
		  function pulse(s) { surge = Math.max(surge, s); kick(); }

		  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
		  ro?.observe(canvas);
		  resize();
		  kick();
		  return {
		    setCover, setPlaying, setSpeed, pulse, resize,
		    time: () => time,
		    dispose() { ro?.disconnect(); if (raf) cancelAnimationFrame(raf); raf = 0; },
		  };
		}

		// Generated by rig/fit.py �� 3D whale-tail model fitted to the built-in outline. Do not edit.
		const RIG_MODEL = {"base": [6.885, 13.742], "knee": [0.18, 0.42], "points": [[2.1648, -0.0016, 0.0], [2.5462, -1.51, -0.0004], [2.0344, -3.6863, -0.0001], [1.3734, -4.6359, -0.0], [1.0082, -5.3867, 0.0002], [0.9886, -6.0534, 0.0002], [1.5413, -6.1487, -0.4709], [3.3841, -6.7788, -0.4777], [4.2735, -7.2531, -0.4309], [4.9285, -7.6921, -0.3103], [6.0607, -8.4485, -0.1513], [6.8386, -9.8354, -0.0521], [7.1885, -10.8489, -0.0112], [7.2554, -11.0282, 0.0068], [7.069, -11.143, 0.0291], [6.9179, -11.0664, 0.0661], [5.8869, -10.5186, 0.1101], [4.6929, -10.6348, 0.1337], [3.4987, -10.6507, 0.1184], [2.0883, -10.6563, 0.0665], [0.8233, -10.0037, 0.0091], [0.2285, -9.6087, -0.0382], [0.0745, -9.5058, -0.0788], [-0.1082, -9.5465, -0.0788], [-0.1419, -9.6861, -0.0382], [-0.5374, -10.6821, 0.0091], [-1.905, -11.3309, 0.0665], [-4.0535, -11.0106, 0.1184], [-5.1383, -10.8464, 0.1337], [-6.1247, -11.0136, 0.1101], [-6.67, -11.2182, 0.0661], [-6.8127, -11.2576, 0.0291], [-7.0008, -11.1758, 0.0068], [-7.047, -11.0305, -0.0112], [-7.3238, -10.0486, -0.0521], [-7.4806, -8.0805, -0.1513], [-3.6684, -6.8861, -0.3103], [-3.0167, -6.6776, -0.4309], [-2.4376, -6.5536, -0.4777], [-1.9529, -5.8045, -0.4709], [-1.4515, -5.568, 0.0002], [-1.4988, -4.4487, 0.0002], [-1.3157, -4.3275, -0.0], [-1.7135, -2.4827, -0.0001], [-1.7151, -1.6541, -0.0004], [-2.1648, 0.0016, 0.0]], "s": [-0.0, 0.1186, 0.2326, 0.3386, 0.375, 0.438, 0.4567, 0.4908, 0.5084, 0.5306, 0.6349, 0.7463, 0.8119, 0.8222, 0.8292, 0.8244, 0.802, 0.8024, 0.8107, 0.8142, 0.7654, 0.7169, 0.71, 0.71, 0.7169, 0.7654, 0.8142, 0.8107, 0.8024, 0.802, 0.8244, 0.8292, 0.8222, 0.8119, 0.7463, 0.6349, 0.5306, 0.5084, 0.4908, 0.4567, 0.438, 0.375, 0.3386, 0.2326, 0.1186, -0.0], "rest": {"yaw": -0.46469391334349025, "pitch": -0.32070425005395803, "rollB": -0.15598880189699324, "rollT": 0.20289452554434081}};

		// Surface loops for the "Deep diving" whale tail. The flat cut at the bottom of the built-in icon is the
		// waterline (SF_WATER): the tail model's stock is continued below it and everything under the line is
		// clipped, so the tail only ever rises out of / slides into the water. The water itself is not drawn; it
		// shows only where something touches it (ripples, collars, drips, bubbles, blows).
		// RIG_MODEL (rig-model.js) is the built-in outline lifted into 3D: 46 cubic control points of a
		// mirror-symmetric tail whose rest pose projects exactly onto the icon. Loops: surface-anims.js (SF_DEFS);
		// the spout's blow: noto-blow.js.

		const SF_WATER = 13.742;
		const SF_TAU = Math.PI * 2;
		const SF_SR = 120;
		const sfClamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
		const sfSeg = (t, a, b) => sfClamp((t - a) / (b - a));
		const sfSmooth = (k) => k * k * (3 - 2 * k);
		const sfEaseIn = (k) => k * k;
		const sfEaseOut = (k) => 1 - (1 - k) * (1 - k);
		const sfEaseOut3 = (k) => 1 - Math.pow(1 - k, 3);
		const sfEaseInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
		const sfBackOut = (k, s = 1.70158) => 1 + (s + 1) * Math.pow(k - 1, 3) + s * Math.pow(k - 1, 2);
		const sfBump = (t, a, b) => Math.sin(Math.PI * sfSeg(t, a, b));
		const sfLerp = (a, b, k) => a + (b - a) * k;
		/** 0 outside [a, b], eases in and out inside: envelope for small "alive" motions during holds */
		const sfEnv = (t, a, b, edge = 0.25) => sfSmooth(sfSeg(t, a, a + edge)) * (1 - sfSmooth(sfSeg(t, b - edge, b)));

		// ---------------------------------------------------------------- tail model (stock continued under water)
		const SF_MODEL = (() => {
		  const P = RIG_MODEL.points, S = RIG_MODEL.s;
		  // right line: deep → just below p0 (keeps the tangent at p0); left line: just below p45 → deep
		  const r = [[2.9, 7.2, 0], [2.24, 3.4, 0], [2.012, 0.602, 0]];
		  const l = [[-2.345, 0.664, 0], [-2.66, 3.4, 0], [-3.2, 7.2, 0]];
		  return { points: [...r, ...P, ...l], s: [-0.5, -0.3, -0.1, ...S, -0.1, -0.3, -0.5] };
		})();
		// indices into the projected outline: fluke tips, trailing-edge notch, a point on each lower (leading) edge
		const SF_TIP_R = 3 + 13, SF_TIP_L = 3 + 32, SF_NOTCH = 3 + 22, SF_EDGE_R = 3 + 9, SF_EDGE_L = 3 + 37;

		/** Default pose = the original icon. All angles in radians, lengths in 16-unit viewBox units. */
		function sfRestPose() {
		  const r = RIG_MODEL.rest;
		  return {
		    yaw: r.yaw, pitch: r.pitch, rollB: r.rollB, rollT: r.rollT,
		    twist: 0,        // extra yaw at the flukes relative to the base (stock twists like a rope)
		    flexP: 0,        // flukes pitch about their span axis (fluke stroke)
		    dihed: 0,        // flukes fold toward (+) / away from (−) the viewer (wing dihedral)
		    curl: 0,         // tips curl, grows with |x|
		    asym: 0,         // both flukes roll the same way about the stock (one tip rises, the other drops)
		    tx: 0, ty: 0, sx: 1, sy: 1,
		    ang: 0,          // rotation in the screen plane about the base
		  };
		}

		/** Project the extended tail: fold / flex the flukes, yaw (with twist along the height), pitch, roll
		 *  bending from base to flukes, then squash/stretch about the base, rotation `ang` and translation. */
		function sfProject(p) {
		  const { base, knee } = RIG_MODEL;
		  const { points, s } = SF_MODEL;
		  const out = new Array(points.length);
		  const cP = Math.cos(p.pitch), sP = Math.sin(p.pitch);
		  const ca = Math.cos(p.ang), sa = Math.sin(p.ang);
		  for (let i = 0; i < points.length; i++) {
		    let [x, y, z] = points[i];
		    const si = s[i];
		    const w = Math.min(1, Math.max(0, (si - knee[0]) / (knee[1] - knee[0])));   // stock → fluke
		    const fl = Math.min(1, Math.max(0, (si - 0.42) / 0.2));                     // fluke membership
		    if (fl > 0) {
		      const ax = Math.min(1, Math.abs(x) / 7);
		      // dihedral (each fluke hinges about a vertical line at its root) and asym
		      const fold = p.dihed * Math.sign(x) + p.asym;
		      if (fold) {
		        const a = fold * fl * Math.pow(ax, 0.5);
		        const c = Math.cos(a), sn = Math.sin(a);
		        const x0 = x, z0 = z;
		        x = x0 * c + z0 * sn;
		        z = -x0 * sn + z0 * c;
		      }
		      // chordwise flex: flukes pitch about the span axis through the root (y ≈ -6)
		      const f = (p.flexP + p.curl * ax * ax) * fl;
		      if (f) {
		        const yr = -6.2, dy = y - yr, c = Math.cos(f), sn = Math.sin(f);
		        y = yr + dy * c - z * sn;
		        z = dy * sn + z * c;
		      }
		    }
		    const yaw = p.yaw + p.twist * (si - 0.8);
		    const cy = Math.cos(yaw), sy = Math.sin(yaw);
		    let X = x * cy + z * sy, Z = -x * sy + z * cy, Y = y;
		    const Y2 = Y * cP - Z * sP;
		    Z = Y * sP + Z * cP; Y = Y2;
		    const roll = p.rollB + (p.rollT - p.rollB) * w;
		    const cr = Math.cos(roll), sr = Math.sin(roll);
		    let px = X * cr - Y * sr, py = X * sr + Y * cr;
		    px *= p.sx; py *= p.sy;
		    out[i] = [base[0] + px * ca - py * sa + p.tx, base[1] + px * sa + py * ca + p.ty, Z];   // Z: depth, larger = further away
		  }
		  return out;
		}

		const sfR = (v) => Math.round(v * 1000) / 1000;
		function sfPath(pts) {
		  let d = `M${sfR(pts[0][0])} ${sfR(pts[0][1])}`;
		  for (let i = 1; i + 2 < pts.length; i += 3) d += `C${sfR(pts[i][0])} ${sfR(pts[i][1])} ${sfR(pts[i + 1][0])} ${sfR(pts[i + 1][1])} ${sfR(pts[i + 2][0])} ${sfR(pts[i + 2][1])}`;
		  return d;
		}
		function sfPoly(pts) {
		  let d = '';
		  for (let i = 0; i < pts.length; i++) d += (i ? 'L' : 'M') + sfR(pts[i][0]) + ' ' + sfR(pts[i][1]);
		  return d;
		}
		/** x positions where the outline crosses the waterline */
		function sfCrossings(pts) {
		  const xs = [];
		  const bez = (a, b, c, d, u) => { const v = 1 - u; return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d; };
		  let px = pts[0][0], py = pts[0][1];
		  for (let i = 1; i + 2 < pts.length; i += 3) {
		    for (let k = 1; k <= 8; k++) {
		      const u = k / 8;
		      const x = bez(pts[i - 1][0], pts[i][0], pts[i + 1][0], pts[i + 2][0], u), y = bez(pts[i - 1][1], pts[i][1], pts[i + 1][1], pts[i + 2][1], u);
		      if ((py - SF_WATER) * (y - SF_WATER) < 0) xs.push(px + ((SF_WATER - py) / (y - py)) * (x - px));
		      px = x; py = y;
		    }
		  }
		  return xs;
		}

		// ---------------------------------------------------------------- frames
		/** an empty frame: everything sfDraw can draw, as lists (see sfDraw for the fields) */
		const sfEmptyFrame = () => ({ tail: null, ghosts: [], shapes: [], ripples: [], drops: [], rings: [], strokes: [], fills: [] });
		/** afterimages of the tail where it moves fast: prevPts are the projected tails 1, 2, 3 steps earlier */
		function sfGhosts(fr, main, prevPts) {
		  let prev = main;
		  prevPts.forEach((g, i) => {
		    let disp = 0;
		    for (let j = 3; j < g.length - 3; j += 3) disp = Math.max(disp, Math.hypot(g[j][0] - prev[j][0], g[j][1] - prev[j][1]));
		    const a = sfClamp((disp - 0.6) / 2.2) * [0.28, 0.15, 0.08][i];
		    if (a > 0.02) fr.ghosts.push({ d: sfPath(g), a });
		    prev = g;
		  });
		}

		// ---------------------------------------------------------------- water fx
		// Everything is a pure function of t, so any frame can be drawn on its own. A frame can be limited to the
		// effects that start inside [fr.fxMin, fr.fxMax] (a loop entered or left halfway keeps only its own share).
		const sfFx = (fr, t0) => (fr.fxMin == null || t0 >= fr.fxMin) && (fr.fxMax == null || t0 <= fr.fxMax);

		/** ripple ring on the water: grows from r0 to r1 and fades; rings weaken as they spread */
		function sfRipple(fr, t, t0, dur, cx, r0, r1, a0, flat = 0.2, w = 0.55, dash = null) {
		  if (sfFx(fr, t0)) sfRipple0(fr, t, t0, dur, cx, r0, r1, a0, flat, w, dash);
		}
		function sfRipple0(fr, t, t0, dur, cx, r0, r1, a0, flat = 0.2, w = 0.55, dash = null) {
		  const k = (t - t0) / dur;
		  if (k <= 0 || k >= 1) return;
		  const rx = r0 + (r1 - r0) * sfEaseOut3(k);
		  fr.ripples.push({ cx, cy: SF_WATER + 0.12, rx, ry: Math.max(0.2, rx * flat), a: a0 * Math.pow(1 - k, 1.4), w, dash });
		}
		/** the calm, smooth patch a diving tail leaves behind (a "flukeprint"), drawn as a faint dashed oval */
		function sfPrint(fr, t, t0, dur, cx, w0) {
		  const k = (t - t0) / dur;
		  if (k <= 0 || k >= 1 || !sfFx(fr, t0)) return;
		  const rx = w0 * (1 + 0.55 * sfEaseOut(k));
		  fr.ripples.push({ cx, cy: SF_WATER + 0.15, rx, ry: rx * 0.17, a: 0.42 * Math.sin(Math.PI * Math.pow(k, 0.6)), w: 0.42, dash: [0.5, 0.75] });
		}
		function sfLand(y, vy, g) {
		  const c = y - SF_WATER - 0.25, disc = vy * vy - 2 * g * c;
		  return (-vy + Math.sqrt(Math.max(0, disc))) / g;
		}
		/** ballistic drop with air drag; shrinks a little as it flies and leaves a tiny ring where it lands */
		function sfDrop(fr, t, t0, x, y, vx, vy, r = 0.45, g = 40, ring = 0.5) {
		  const k = t - t0;
		  if (k <= 0 || !sfFx(fr, t0)) return;
		  const tl = sfLand(y, vy, g);
		  if (k < tl) {
		    fr.drops.push({ x: x + vx * k, y: y + vy * k + 0.5 * g * k * k, r: r * (1 - 0.25 * k / tl), a: 1 });
		    return;
		  }
		  if (ring) sfRipple0(fr, t, t0 + tl, 0.42, x + vx * tl, 0.25, 1.5 * ring, 0.5 * ring, 0.25, 0.45);
		}
		/** water running off an edge: a drip hangs and stretches, pinches off, falls (with a short streak while
		 *  it is fast) and lands with a tiny ring. A drip that could not land (ring included) before `until` is
		 *  never started, so nothing is cut off at the end of a loop. */
		function sfStreak(fr, t, t0, x, y, len = 0.9, ring = 0.45, until = Infinity) {
		  const k = t - t0;
		  if (k <= 0 || !sfFx(fr, t0)) return;
		  const hang = 0.12;
		  if (t0 + hang + sfLand(y + len, 0, 38) + (ring ? 0.4 : 0) > until) return;
		  if (k < hang) {
		    const s = sfEaseIn(k / hang) * len;
		    fr.strokes.push({ d: `M${sfR(x)} ${sfR(y)}L${sfR(x)} ${sfR(y + s)}`, a: 0.85, w: 0.5 });
		    return;
		  }
		  const g = 38, kk = k - hang, y0 = y + len;
		  const tl = sfLand(y0, 0, g);
		  if (kk < tl) {
		    const yy = y0 + 0.5 * g * kk * kk, v = g * kk;
		    const tail = Math.min(1.6, 0.035 * v);
		    if (tail > 0.15) fr.strokes.push({ d: `M${sfR(x)} ${sfR(yy - tail)}L${sfR(x)} ${sfR(yy)}`, a: 0.45, w: 0.4 });
		    fr.drops.push({ x, y: yy, r: 0.36, a: 1 });
		    return;
		  }
		  if (ring) sfRipple0(fr, t, t0 + hang + tl, 0.4, x, 0.2, 1.3 * ring, 0.5 * ring, 0.25, 0.42);
		}
		/** bubble that rises to the surface, sits for a moment and pops */
		function sfBubble(fr, t, t0, x, r = 0.5) {
		  const k = t - t0;
		  if (k <= 0 || k > 0.75 || !sfFx(fr, t0)) return;
		  if (k < 0.5) {
		    const g = sfBackOut(sfClamp(k / 0.2), 2.0);
		    const wob = 1 + 0.06 * Math.sin(k * 40) * (1 - k / 0.5);
		    fr.rings.push({ x, y: SF_WATER - r * g * 0.85, rx: r * g * wob, ry: r * g / wob, a: 0.95, w: 0.5 });
		  } else {
		    const q = (k - 0.5) / 0.25;
		    fr.rings.push({ x, y: SF_WATER - r * 0.85, rx: r * (1 + 1.1 * q), ry: r * (1 + 0.6 * q), a: 0.75 * (1 - q), w: 0.4 });
		    if (q < 0.6) for (const s of [-1, 1]) fr.drops.push({ x: x + s * r * (0.8 + 1.4 * q), y: SF_WATER - r - 0.9 * q + 1.2 * q * q, r: 0.2, a: 1 - q / 0.6 });
		  }
		}
		/** water clinging to something crossing the surface: a lip pulled up beside it (k > 0, rising),
		 *  or a little dimple pulled in (k < 0, sinking) */
		function sfCollar(fr, xs, k) {
		  const a = sfClamp((Math.abs(k) - 0.12) / 0.6);
		  if (a <= 0) return;
		  for (const x of xs) {
		    for (const s of [-1, 1]) {
		      const x1 = x + s * 0.12, x2 = x + s * (0.55 + 0.3 * a);
		      const lift = k > 0 ? 0.5 * a : -0.25 * a;
		      fr.strokes.push({ d: `M${sfR(x2)} ${sfR(SF_WATER + 0.05)}Q${sfR(x + s * 0.28)} ${sfR(SF_WATER + 0.02)} ${sfR(x1)} ${sfR(SF_WATER - lift)}`, a: 0.6 * a, w: 0.45 });
		    }
		  }
		}
		/** top of a body that is mostly under water: a circle of radius r whose centre sits `depth` below the
		 *  surface; only the part above the water shows (clipped by the waterline) */
		function sfHump(cx, depth, r) {
		  const cy = SF_WATER + depth, pts = [];
		  for (let i = 0; i <= 40; i++) { const a = -Math.PI + (i / 40) * Math.PI; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
		  return pts;
		}

		// ---------------------------------------------------------------- baking
		function sfBake(def) {
		  const N = Math.round(def.period * SF_SR);
		  const frames = new Array(N + 1);
		  const springs = {}, prevv = {};
		  const dt = 1 / SF_SR;
		  const events = [];
		  let last = null;
		  for (let n = 0; n <= N; n++) {
		    const t = n * dt;
		    const p = sfRestPose();
		    const c = {
		      spring(name, target, hz, zeta) {
		        let s = springs[name];
		        if (!s) s = springs[name] = { x: target, v: 0 };
		        const w = SF_TAU * hz;
		        for (let i = 0; i < 4; i++) {
		          const h = dt / 4;
		          s.v += (-w * w * (s.x - target) - 2 * zeta * w * s.v) * h;
		          s.x += s.v * h;
		        }
		        return s.x;
		      },
		      vel(name, value) {
		        const pv = prevv[name];
		        prevv[name] = value;
		        return pv === undefined ? 0 : (value - pv) / dt;
		      },
		    };
		    def.drive(t, p, c);
		    // last quarter second: ease whatever the springs still carry back onto the resting pose, so the next
		    // loop starts exactly where this one ends
		    const end = sfSmooth(sfSeg(t, def.period - 0.25, def.period));
		    if (end > 0) {
		      const r = sfRestPose();
		      r.yaw += SF_TAU * Math.round((p.yaw - r.yaw) / SF_TAU);     // whole turns look the same: don't unwind them
		      for (const key in p) p[key] = sfLerp(p[key], r[key], end);
		    }
		    frames[n] = p;
		    // tracked points (fluke tips, notch) crossing the waterline
		    const pts = sfProject(p);
		    if (last) {
		      for (const idx of def.track) {
		        const y0 = last[idx][1], y1 = pts[idx][1];
		        if ((y0 - SF_WATER) * (y1 - SF_WATER) < 0) events.push({ t, idx, x: pts[idx][0], dir: y1 > y0 ? 'in' : 'out' });
		      }
		    }
		    last = pts;
		  }
		  return { frames, def, events, cache: new Map() };
		}
		function sfPoseAt(baked, t) {
		  const f = baked.frames;
		  const x = Math.max(0, Math.min(f.length - 1.0001, t * SF_SR));
		  const n = Math.floor(x), k = x - n;
		  const a = f[n], b = f[n + 1];
		  const p = {};
		  for (const key in a) p[key] = a[key] + (b[key] - a[key]) * k;
		  return p;
		}
		/** projected tail at time t, memoised (fx use it to launch drips from the flukes) */
		function sfTailAt(baked, t) {
		  const key = Math.round(t * 1000);
		  let v = baked.cache.get(key);
		  if (!v) { v = sfProject(sfPoseAt(baked, key / 1000)); baked.cache.set(key, v); }
		  return v;
		}

		const SF_BAKED = {};

		/** Everything needed to draw one frame of loop `name` at time t.
		 *  opt.noTail: water only; opt.fxMin / opt.fxMax: keep only effects that start inside that window. */
		function sfFrame(name, t, opt = {}) {
		  const baked = SF_BAKED[name] || (SF_BAKED[name] = sfBake(SF_DEFS[name]));
		  const def = baked.def;
		  const fr = Object.assign(sfEmptyFrame(), { fxMin: opt.fxMin, fxMax: opt.fxMax });
		  const pose = sfPoseAt(baked, t);
		  const main = sfProject(pose);
		  if (!opt.noTail) {
		    fr.tail = sfPath(main);
		    sfGhosts(fr, main, [1, 2, 3].map((k) => sfProject(sfPoseAt(baked, Math.max(0, t - k * 0.024)))));
		    // water clinging to the tail where it crosses the surface, while it moves up or down
		    if (def.collar !== false) {
		      const vy = (pose.ty - sfPoseAt(baked, Math.max(0, t - 1 / 60)).ty) * 60;
		      sfCollar(fr, sfCrossings(main), -vy / 9);
		    }
		  }
		  // tracked points (fluke tips, notch) slipping in / popping out of the water: a small ring each, plus a
		  // flicked drop on the way in unless the loop asks for rings only (tipFx: 'ring')
		  for (const e of baked.events) {
		    if (!sfFx(fr, e.t)) continue;
		    if (e.dir === 'in') {
		      sfRipple(fr, t, e.t, 0.55, e.x, 0.25, 2.0, 0.6, 0.24, 0.45);
		      if (def.tipFx !== 'ring') sfDrop(fr, t, e.t + 0.01, e.x, SF_WATER - 0.3, (e.idx === SF_TIP_L ? -1 : 1) * 0.9, -6.5, 0.32, 40, 0);
		    } else {
		      sfRipple(fr, t, e.t, 0.5, e.x, 0.25, 1.6, 0.45, 0.24, 0.42);
		    }
		  }
		  def.fx(t, fr, (tt) => sfTailAt(baked, tt));
		  return fr;
		}

		/** Draw a frame; ctx must already map viewBox units. k scales every opacity (cross-fades).
		 *  ripples / rings: ellipses on / at the water; ghosts, shapes (the head) and the tail: paths, clipped to
		 *  above the waterline; strokes: small paths (drips, collars); drops: filled dots; fills: solid water (blows). */
		function sfDraw(ctx, fr, color, k = 1) {
		  ctx.strokeStyle = ctx.fillStyle = color;
		  ctx.lineJoin = ctx.lineCap = 'round';
		  for (const r of fr.ripples) {
		    ctx.globalAlpha = r.a * k; ctx.lineWidth = r.w;
		    if (r.dash) ctx.setLineDash(r.dash);
		    ctx.beginPath(); ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, SF_TAU); ctx.stroke();
		    if (r.dash) ctx.setLineDash([]);
		  }
		  ctx.save();
		  ctx.beginPath(); ctx.rect(-40, -40, 96, 40 + SF_WATER); ctx.clip();
		  ctx.lineWidth = 1;
		  for (const g of fr.ghosts) { ctx.globalAlpha = g.a * k; ctx.stroke(new Path2D(g.d)); }
		  ctx.globalAlpha = k;
		  for (const s of fr.shapes) ctx.stroke(new Path2D(s.d));
		  if (fr.tail) ctx.stroke(new Path2D(fr.tail));
		  ctx.restore();
		  for (const s of fr.strokes) { ctx.globalAlpha = s.a * k; ctx.lineWidth = s.w; ctx.stroke(new Path2D(s.d)); }
		  for (const r of fr.rings) {
		    ctx.globalAlpha = r.a * k; ctx.lineWidth = r.w;
		    ctx.beginPath(); ctx.ellipse(r.x, r.y, r.rx, r.ry, 0, 0, SF_TAU); ctx.stroke();
		  }
		  for (const d of fr.drops) {
		    if (d.r <= 0.03 || d.a <= 0.02) continue;
		    ctx.globalAlpha = d.a * k;
		    ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, SF_TAU); ctx.fill();
		  }
		  // solid water (blows): kept above clipY (the blowhole) and out of the hole (the head it comes out of)
		  for (const f of fr.fills) {
		    ctx.save();
		    ctx.beginPath(); ctx.rect(-40, -40, 96, 40 + f.clipY); ctx.clip();
		    if (f.hole) {
		      const cp = new Path2D();
		      cp.rect(-40, -40, 96, 96);
		      cp.moveTo(f.hole[0] + f.hole[2], f.hole[1]); cp.arc(f.hole[0], f.hole[1], f.hole[2], 0, SF_TAU);
		      ctx.clip(cp, 'evenodd');
		    }
		    ctx.globalAlpha = k;
		    ctx.fill(new Path2D(f.d));
		    ctx.restore();
		  }
		  ctx.globalAlpha = k;
		}

		// Beat-locked whale-tail motion on the dsh-motion rig (rig-model.js + surface.js must be loaded first).
		// A reactive tail always moves after the kick it heard. This one runs on a beat clock instead: the clock learns the
		// beat period from the kicks and keeps its phase on them, so the motion can lift before a beat and land on it.
		//
		// API
		//   const clock = makeBeatClock();
		//     clock.beat(t, strength = 1)   a kick heard at time t (seconds)
		//     clock.step(dt, now)           advance; returns { phase 0..1, period (s), conf 0..1, index (beats counted) }
		//   const frame = makeGroove(kind = 'rotate', sway = 'none');
		//     kind   what the two flukes do:  'slap' | 'swing' | 'wave'  (GV_KINDS), or
		//            'rotate'                 the three in turn (GV_ORDER), GV_TURN beats each, changing on a bar line with
		//                                     a blend of the bend angles over the beat before it
		//     sway   what the whole tail does about its pinned base, under the flukes (GV_SWAYS):
		//            'none' | 'whip' (side to side) | 'nod' (toward / away from the viewer) | 'twist' (about its own axis)
		//            | 'stir' (the tail goes round a small circle)
		//     frame(dt, clk, base)   clk = what clock.step returned -> an sfEmptyFrame() with .tail = the outline path.
		//                      Exactly the rest outline (sfPath(sfProject(sfRestPose()))) once clk.conf has gone to 0.
		//                      base: a rig pose to move about instead of the resting one (the tail turning into another loop
		//                      while the groove dies away on it, or out of one while the groove comes in); clk.tau: how fast
		//                      the motion follows clk.conf (default 0.3 s)
		//     frame.state()    { kind, next, mix, beat }: the fluke groove playing, the one blending in (mix 0..1), beat count
		//     frame.resting()  true once the motion has died away completely (the outline is exactly the base pose)
		//   makeGroove('rotate', '<sway>') is the full motion; makeGroove('slap') etc. are the flukes alone, as before.
		//
		// The point where the tail meets the water (RIG_MODEL.base) never moves and nothing is drawn on the water: every
		// sway turns, bends or tilts the tail about that point.

		function makeBeatClock() {
		  let period = 0.5, phase = 0, last = -1, conf = 0, index = 0, prevPhase = 0;
		  const gaps = [];
		  return {
		    // a kick heard at time t (seconds, on the same clock as step's now)
		    beat(t, strength = 1) {
		      if (last >= 0) {
		        // a gap may span several beats (a kick the detector missed): read it as whole beats of the current period
		        const g = t - last, n = Math.max(1, Math.round(g / period)), unit = g / n;
		        if (n <= 4 && unit > 0.3 && unit < 0.95 && (gaps.length < 3 || Math.abs(unit - period) / period < 0.2)) {
		          gaps.push(unit); if (gaps.length > 9) gaps.shift();
		          const p = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
		          period += (p - period) * 0.35;
		        }
		      }
		      last = t;
		      let err = phase > 0.5 ? phase - 1 : phase;      // > 0: the clock is past the beat already
		      if (Math.abs(err) < 0.35) phase -= err * 0.4;   // pull gently; a stray off-beat kick is ignored
		      if (phase < 0) phase += 1;
		      conf = Math.min(1, conf + 0.2 + 0.25 * strength);
		    },
		    // a new song: forget the tempo heard so far, so the next song's kicks set it afresh; the clock runs on at the old
		    // one meanwhile, and the period glides over to the new one as its kicks come in
		    retune() { gaps.length = 0; },
		    // the clock as it stands, for a new instance on the same page (the plugin reloading) to go on from
		    save: () => ({ period, phase, last, conf, index, gaps: [...gaps] }),
		    load(s) { ({ period, phase, last, conf, index } = s); gaps.splice(0, gaps.length, ...s.gaps); },
		    step(dt, now) {
		      prevPhase = phase;
		      phase += dt / period;
		      if (phase >= 1) { const k = Math.floor(phase); phase -= k; index += k; }   // a long step (nothing drew for a while)
		      if (last < 0 || now - last > period * 2.5) conf *= Math.exp(-dt / 0.7);   // music stopped or a quiet bridge
		      return { phase, period, conf, index };
		    },
		  };
		}

		// ---------------------------------------------------------------- fluke grooves
		// In a fluke groove only the flukes move; what the rest of the tail does is the sway's business (further down).
		// The rig's own fluke parameters (flexP, dihed, curl, asym) turn the flukes in depth, which at 14 px shows only as a
		// little foreshortening. What reads is the tips travelling up and down on screen, so the motion here is a spanwise
		// bend of the projected outline: each fluke point turns about the fluke root by an angle that grows toward the tip,
		// and it reads the motion curve a little later the further out it sits. Root leads, tip trails and swings wider
		// (a whip); the tips are the part that lands on the beat. With zero bend the outline stays as projected.
		//
		// Principles applied: wave action / successive breaking of joints and drag (Art Babbitt; Brian Lemay's notes),
		// "the accent pose sits on the beat, the wind-up fills the gap before it" (Animator Island, Animating to Music),
		// run the animation clock in beats, not seconds (Sonic Bloom, Koreographer), and whale flukes themselves: the
		// tips are the flexible part and trail the centre of the fluke through each stroke (Fish 1998; Fish et al. 2006).

		const GV = (() => {
		  const { points, s } = SF_MODEL;
		  return {
		    side: points.map((q) => (q[0] < 0 ? -1 : 1)),
		    // 0 at the fluke root .. 1 at the tip; zero for the whole stock
		    span: points.map((q, i) => sfClamp((s[i] - 0.42) / 0.2) * Math.min(1, Math.abs(q[0]) / 7.2)),
		  };
		})();

		/** Turn the fluke points of a projected outline about the fluke root, in place. f = 1 at the root .. 0 at the
		 *  tip, so a caller can let each point read its curve a little later the further out it sits.
		 *  bend(side, f) -> tip angle, + = tip up (the two flukes mirror each other);
		 *  rot(f)        -> angle both flukes turn the same way (same sense as the rig's roll), optional */
		function gvShape(pts, bend, rot) {
		  // hinge of both flukes on screen: middle of the fluke root (between the notch and the top of the stock)
		  const n = pts[SF_NOTCH], r = pts[3 + 5], l = pts[3 + 40];
		  const ax = (n[0] + (r[0] + l[0]) / 2) / 2, ay = (n[1] + (r[1] + l[1]) / 2) / 2;
		  for (let i = 0; i < pts.length; i++) {
		    const d = GV.span[i];
		    if (d <= 0) continue;
		    const phi = -GV.side[i] * bend(GV.side[i], 1 - d) * Math.pow(d, 1.35) + (rot ? rot(1 - d) * d : 0);
		    if (!phi) continue;
		    const c = Math.cos(phi), sn = Math.sin(phi);
		    const x = pts[i][0] - ax, y = pts[i][1] - ay;
		    pts[i][0] = ax + x * c - y * sn; pts[i][1] = ay + x * sn + y * c;
		  }
		  return pts;
		}

		/** sfProject, except that a pitch away from the rest pitch is taken up gradually over the lower stock: with the
		 *  rig's yaw a pitch would otherwise slide the two waterline points a little. Under water nothing moves at all.
		 *  rest: the pitch the sways are added to (the resting pose's, or a base pose's) */
		function gvProject(pose, rest = RIG_MODEL.rest.pitch) {
		  const pts = sfProject(pose);
		  if (pose.pitch === rest) return pts;
		  const low = sfProject({ ...pose, pitch: rest }), { s } = SF_MODEL;
		  for (let i = 0; i < pts.length; i++) {
		    const w = sfSmooth(sfClamp(s[i] / 0.3));
		    if (w < 1) { pts[i][0] = sfLerp(low[i][0], pts[i][0], w); pts[i][1] = sfLerp(low[i][1], pts[i][1], w); }
		  }
		  return pts;
		}

		// what is left of a hit, t beats after it: a damped swing that starts from rest at the extreme (the tip stops dead
		// on the beat, then rebounds and settles), so a hold is never frozen
		const gvRing = (t, tau, f) => { const w = SF_TAU * f; return Math.exp(-t / tau) * (Math.cos(w * t) + Math.sin(w * t) / (tau * w)); };
		// one stretch between two accents: at beat-time u (0..len) after an accent of value v0, settle toward `rest`, drift
		// into the wind-up `wind` (reached at `go`), then accelerate into the next accent v1, arriving exactly at len
		function gvPhrase(u, len, v0, rest, wind, go, v1, tau = 0.13, f = 2.1, sharp = 2.4) {
		  if (u >= go) return sfLerp(wind, v1, Math.pow(sfSeg(u, go, len), sharp));
		  return sfLerp(rest, wind, sfSmooth(sfSeg(u, 0.22, go))) + (v0 - rest) * gvRing(u, tau, f);
		}

		const GV_KINDS = {
		  // 拍: both flukes lift a little, slap down together on the beat, bounce back up and settle
		  slap: {
		    lag: 0.13,
		    bend(U) {
		      const n = Math.floor(U), u = U - n;
		      const hit = (k) => (k & 1 ? -0.18 : -0.225);             // every other beat a touch lighter
		      const v = gvPhrase(u, 1, hit(n), 0.012, 0.1, 0.845, hit(n + 1));
		      return () => v;
		    },
		  },
		  // 跷跷板: one fluke snaps down on a beat while the other lifts, the next beat they swap
		  swing: {
		    lag: 0.15,
		    bend(U) {
		      const one = (W) => {                                      // one fluke over two beats: down at 0, up at 1
		        const w = W - 2 * Math.floor(W / 2);
		        return w < 1 ? gvPhrase(w, 1, -0.23, -0.05, -0.065, 0.76, 0.085, 0.14, 1.9, 1.7)
		          : gvPhrase(w - 1, 1, 0.085, 0.06, 0.105, 0.85, -0.23, 0.2, 1.4, 2.6);
		      };
		      const R = one(U), L = one(U + 1);
		      return (side) => (side > 0 ? R : L);
		    },
		  },
		  // 波浪: a wave runs out along both flukes without ever stopping, each crest reaching the tips on the beat
		  wave: {
		    lag: 0.34,
		    bend(U) {
		      return (side) => {
		        const V = U - (side < 0 ? 0.035 : 0);                   // the two flukes a hair apart, like two hands
		        const u = V - Math.floor(V);
		        // falls for two thirds of the beat, then sweeps up into the crest: slow out, fast in
		        const ps = u < 0.66 ? 0.5 * (u / 0.66) : 0.5 + 0.5 * ((u - 0.66) / 0.34);
		        return -0.05 + 0.13 * Math.cos(SF_TAU * ps) + 0.02 * Math.cos(SF_TAU * 2 * ps);
		      };
		    },
		  },
		};

		// ---------------------------------------------------------------- whole-tail sways
		// The tail as a whole swings under the fluke grooves, always about the pinned base. Each sway is a curve in beats
		// that the tail reads at two moments: the stock `lag` beats ahead, the flukes on time. So the stock leads, the
		// flukes trail behind it and are thrown a little further (a whip), and it is the fluke tips that arrive on the beat.
		// A sway adds to the pose for sfProject and, where the trailing shows in the screen plane, returns a turn of the
		// flukes for gvShape. `a` (0..1) scales everything; at 0 the pose is the rest pose.

		// the same throw for everything that changes side every beat: +1 on even beats, -1 on odd ones
		const gvAlt = (V) => {
		  const n = Math.floor(V), s = n & 1 ? -1 : 1;
		  return gvPhrase(V - n, 1, s, 0.52 * s, 0.66 * s, 0.56, -s, 0.14, 1.7, 2.1);
		};
		// beat-time that leaves a beat slowly and arrives at the next one fast
		const gvLate = (V) => V + 0.5 * (Math.cos(SF_TAU * V) - 1) / SF_TAU;

		const GV_SWAYS = {
		  none: null,
		  // 左右甩: the stock bends to one side, the next beat to the other (a pendulum on its head); the bottom of the
		  // stock does not move at all, the bend grows from there up to the fluke root
		  whip(U, a, p) {
		    const lag = 0.17, A = 0.115 * a, root = gvAlt(U + lag);
		    p.rollT += A * root;
		    return (f) => { const v = gvAlt(U + lag * f); return A * (0.65 * (v - root) + 0.3 * v); };
		  },
		  // 前后点: the tail tips away from the viewer on the beat (it gets shorter) and rises back toward the viewer
		  // between beats; the flukes stroke after it (flexP) and their tips curl
		  nod(U, a, p) {
		    const lag = 0.15, hit = (k) => (k & 1 ? -0.78 : -1);
		    const cv = (V) => { const n = Math.floor(V); return gvPhrase(V - n, 1, hit(n), 0.05, 0.36, 0.72, hit(n + 1), 0.15, 1.8, 1.9); };
		    const root = cv(U + lag), tip = cv(U);
		    p.pitch += 0.17 * a * root;
		    const fl = 0.17 * a * (1.3 * (tip - root) + 0.55 * tip);
		    p.flexP += fl; p.curl += 0.7 * fl;
		    return null;
		  },
		  // 扭: the tail twists about its own axis like wringing a towel, one way on a beat and back on the next. The
		  // twist is zero at the water and grows with height; the flukes turn last (asym) and furthest
		  twist(U, a, p) {
		    const lag = 0.17, T = 0.25 * a, root = gvAlt(U + lag), tip = gvAlt(U);
		    p.twist += T * root; p.yaw += 0.8 * T * root;           // sfProject: yaw + twist * (s - 0.8), so T * root * s
		    p.asym += T * (0.8 * (tip - root) + 0.3 * tip);
		    return null;
		  },
		  // 画圈: side to side and toward / away a quarter turn apart, so the fluke root goes round a small flat circle
		  // once every two beats without ever stopping; it is furthest out to one side on every beat
		  stir(U, a, p) {
		    const lag = 0.2, A = 0.088 * a, P = 0.19 * a;
		    const W0 = Math.PI * gvLate(U + lag), W1 = Math.PI * gvLate(U), c0 = Math.cos(W0);
		    p.rollT += A * c0;
		    p.pitch += P * Math.sin(W0);
		    p.flexP += P * (1.2 * (Math.sin(W1) - Math.sin(W0)) + 0.4 * Math.sin(W1));
		    return (f) => { const v = Math.cos(Math.PI * gvLate(U + lag * f)); return A * (0.65 * (v - c0) + 0.3 * v); };
		  },
		};

		// ---------------------------------------------------------------- taking turns
		const GV_ORDER = ['slap', 'swing', 'wave'];
		const GV_TURN = 16;               // beats each groove plays (4 bars of 4); the last one of them blends into the next

		function makeGroove(kind = 'rotate', sway = 'none') {
		  if (kind !== 'rotate' && !GV_KINDS[kind]) throw new Error(`makeGroove: unknown kind "${kind}"`);
		  if (!(sway in GV_SWAYS)) throw new Error(`makeGroove: unknown sway "${sway}"`);
		  const S = GV_SWAYS[sway];
		  const REST = sfPath(sfProject(sfRestPose()));
		  let U = 0, prev = null, debt = 0, amp = 0, lastA = 0;
		  // which groove plays at beat-time U, which one is coming, and how far in it is (0 until the last beat of a turn)
		  const turn = () => {
		    if (kind !== 'rotate') return { kind, next: kind, mix: 0 };
		    const k = Math.floor(U / GV_TURN), n = GV_ORDER.length;
		    return { kind: GV_ORDER[((k % n) + n) % n], next: GV_ORDER[(((k + 1) % n) + n) % n], mix: sfSmooth(sfClamp(U - k * GV_TURN - (GV_TURN - 1))) };
		  };
		  function frame(dt, clk, base = null) {
		    // own beat counter: follows the clock's phase, but pays off its corrections (and a moved lead slider) over a
		    // moment instead of jumping. It starts on the clock's beat index, so turns change on the clock's bar lines.
		    if (prev !== null) {
		      let d = clk.phase - prev; d -= Math.round(d);
		      const run = dt / clk.period;
		      debt += d - run; debt -= Math.round(debt);
		      const pay = debt * (1 - Math.exp(-dt / 0.1));
		      debt -= pay; U += run + pay;
		    } else U = (clk.index || 0) + clk.phase;
		    prev = clk.phase;
		    amp += (clk.conf - amp) * (1 - Math.exp(-dt / (clk.tau ?? 0.3)));
		    const a = sfSmooth(sfSeg(amp, 0.04, 0.7));                  // exactly the rest pose once the beat is gone
		    lastA = a;
		    const fr = sfEmptyFrame();
		    if (a <= 0) { fr.tail = base ? sfPath(sfProject(base)) : REST; return fr; }
		    const pose = base ? { ...base } : sfRestPose();
		    const rot = S ? S(U, a, pose) : null;
		    const { kind: k0, next: k1, mix } = turn();
		    const K0 = GV_KINDS[k0], K1 = GV_KINDS[k1];
		    // every point reads the curve at its own moment: the tip at U, the root `lag` beats ahead of it
		    const bend = mix <= 0 ? (side, f) => a * K0.bend(U + K0.lag * f)(side)
		      : (side, f) => a * sfLerp(K0.bend(U + K0.lag * f)(side), K1.bend(U + K1.lag * f)(side), mix);
		    fr.tail = sfPath(gvShape(gvProject(pose, base ? base.pitch : undefined), bend, rot));
		    return fr;
		  }
		  frame.state = () => ({ ...turn(), beat: Math.floor(U) });
		  frame.resting = () => lastA <= 0;                // back on the base pose (the resting one) exactly
		  return frame;
		}

		// Frames 27-43 of the official DSH "sway" (转身) whale-tail loop, copied from dsh-motion/src/official-frames.js
		// (recovered there from a screen recording of DSH; 28x28 alpha masks). One turn: side (27/28) -> front (~36.6)
		// -> side again (~42.5). Do not edit.
		const SWAY_FIRST = 27;
		const SWAY_FRAMES = ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABe0lEQVR42u3UTUhUYRTG8d8dawaUwYpCFMGkwDa2adGiDyIQwUULBcVV0NJ1tJh1i1ZSFBgEQZtIqGgRFNRKjARRCDd+gB9Bg2KQOKWZc2dadBmw7tid1p3VAy//c85zzuGleqT8Q6Q9sCBXO3xV2SdFIw7UBo764phHyu5rrAV8blVa2m2hlxqSg/dsaULgltDj5A33KukHde4oGkgKHlbwJNL1lk0nn+8Lm1oqjX9zJOmS76p3LdIzMtqTVqwzbTZKfMJXq67LJENfyVemec6U0Ji2v2NnbXu65whv+GHR8f2xNnn5P3xdsWFBR3Ws0QcbLoBgz0uf75ZdrD7R0CCyHlrxTk5TJUGPNSsOxre5Y1SAYUWvLdm1adgZh7QYsm4mfo05JecRmDMhkNbtraJQwY6yeZ2/O/h1ElMyOoVS5n10OdrqKV06FIx7Yzuu3km7bkb6mc/xbuJO7rSUyUgvysomBZtteR/pglKMmarfVGtFH3XJ/6g9fgKefmAXYjTndgAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABgElEQVR42u3SvWtTcRjF8c9NTQhqBetrUnGyWIcqWNxURHHzZREc3JwcBQdRV0GRLoKLRXBxEBWKEv8AwerQFoQWcWjRRSxIi5AmoXm5dfkRrMnVG2fPdA78vvwOz/OQrEjWP2iLkq8u9w4+1vRRw5nesAErXilYsGSkF/C0NRcxasmi4c4HmQRwKxYx47y8CRvTgitiRfDWTUOupK06qO5e8Flz5m1IB2bMmhWFNK5ic7qqsZf2OxTSgpxC2rIHNN0JflTNd9fTXdJ2NePtdNyU2BuDfwevabr0S866peGT3X/GjqialPvt6C+omNSfjBXN+2EYfQrrln9Vy4R8EvhA3Vns9E5s2RPHwmoiY9Y8ay9qnfZa9VSEh1bd9VpV03Pn9OuzzYyagW7gDbGjYM40IkPuq4iVfVHW8kgm6nIz0/JGtPBB7HCouMspJxV9U1JS7/xvn4bbwb+wnLT0zpM7KGMq+M82JQ2/Eyyoeh98Wdx9ft2Us6ftdzjhv3rXTzbQYBRUTDWmAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABeUlEQVR42u3Uv2uTURTG8c81VdRiFS21WFoQBYcakU4uRUVwUHBRN3EQO3a2i/4Dzv5AJxEk0E0nB8daJdCtrYtBpREkUCQJmLfkbVwuAU1efePsmZ57zv1yDuece8m2YId/sBPeWnVmUGyXVXVVX00NBl7XMW/WlvdGBgEfaxrFvNQbe/KDizbsRHBH25P8YEkt5glKWmZ+v5DV8C8OGAUd9xTcyAsuKTgbdcWmibylDqt6JcRil31wPC/6yA+Ho76ppemhg3nAWzpOd09FL6UqTv0NC0oaxn7xXLPpm+k/g+e0POvxzviuYjIbG/dR1RGMuKCo0I1c0bKS3eMHEpdwzGcd29Yt2BdjtyXKhvphkxKLAl5omnPXmlTNU5dNu2pdw/5+4ILtOPw17+Iju+i1RKotVTcnBL27VDbspDZWDHUHEIybNWbDklq/fFO23I/6ubrd/dvQu6tFBeWoP9mb9Yx7wQmJ5agb2kL+3+ZoVx9y3n8b3H4CEYJfClwOflMAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABe0lEQVR42uXUu2sUYRTG4Wcnq6vxkphGwWxlRJAQOy+dbP6BYKOgFpHYKmihha2FoJBCAiLBJoWFGNIoeIlIMCm0sAqICtkUioWCkAQ3c1mbYRB31sym9a3ec77vxzmc70J7lWxCQ16bNdAp1mPJTyve29kZeEXTGRckpnV3Aj63rKLkltgL24uDnz0BgRsiU4Ki4CfPUhe4L3S8KPhSXTn1A2I3W7fkNzGn35Gs+hfHbClWcdC6ySyaFFl0Td/GYMljaw6kUcVlS0LfnN/4NtUkxv6IK0Z8ELut69/gCU0X/8rtNiM2no0tV3dEDrdkt5mSeGRXO6zqhzcCXc56YMKY/nSlbFzkYTvwrkhNyTmJXxrWNcy46qRDTvmqnn+MVQ3TArxS16PXsHu+S4RiiVWj+dO9rqkGFs1n2W5HjbrktP35bQbe+ZhObk693cm19rrXkKeitOI+O4qCg8repn7ZVr1FwarQQupXhJpFn1TFwczvUdvcX/ef6zcU018QjSOpGQAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABfUlEQVR42u3UMUiUYRzH8c/ZXRdEJySBlbV0WEuCEBQ4VBBBgejS0ODWpDS4NSQEknuDQbU4ukmLNbsIIkheFKJkJpjoIIWGeu+913K+HPq+511zv+l5fvB9nuf3f/7Pwz/qRKzb46nffjS6WLdAybauxrAmc9bc8dO63kbAvMAIbllRNCRVL/hA6BG44KPAQL3gQ+UKyGlTtrTEJzqs70IdlfGOV3K6672geV9kK7Pzfln03D0nj0f7lT2JZr2WFIVWDDpVG8z5bFNrVZy8Z+aFZuVro132DR/yMvr9saEvodtAylfTMf5NC0rGauX9ZgqkXXHZmaoY75S8IB2LXdVmDG3e61S265MZBWtapHE2ab83Au14bc+Il94q2FMSCu0b1xyPXbRrQgoFs5F7yQ333T2odtxRH8saVQZh5K5arX0VKdOWZcAHmzFNmdCr53SaVAQLmpPyHAWvyZiLjpdJqmBTTGlCM5XxtqAq5THKuh69+pzb9f8A/xXpL5Y4X5/1T99gAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABdElEQVR42u3SsWsUURTF4W9MzEpWgyyCwkIUbBSiSIhYqAT/hoDYmkIEi2AhWNjbqJWioLViGi0UDGKhglgYC4OWCusWcSEiY0J21syMzbCFziwv1p7q3gO/e9677/GPGirx9jlrTWezo8a1ZX6a3ix4U+q8ZStmSs9ToWEtr0QmLcnM2x4K7rbuOtjhltTj0NQ9Etf6i7sqcyYMHLHseb9r6HgRmnlX14F+d8OGr56YMyEaDE7quW9b0dVdtqAl1TPv4CA4ckfPxT92PeWertg5tWp0zBux5l/+IYsyi6aq0RMyF0r8UZesiB1muBT8IrML7HVK3Q+ftCR+eaBpzhEfyhOPy81i2qpcLpfaEOtIZN5pVCXOWvcMV6yZ8d1OE8aN2eqb1xYk5XlNXY9E+Oht1Rq2lHin1dyWIwn/5EReahsBD8VFFZDYcNRTPfDZqEYouF/NUlG3DRXPEgA25d4X9apUFnrHmmP9cXUnS9f3X4P1G3NQZY0Hh3k4AAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABdElEQVR42u3TvUvVURzH8de9FvcqUaaZPVBQXXRUXIKaorbCBq81RVNbtDb0BwQNjUaE4NASToIgoty5oUVLihx6gESxTOzp1v09tFwugvfI704tfabP4XzffM/5nPPl32qve2aNtg5eldhQ88Dh1sBJ606ZktgypjsrlresgrxLZsUW9GYFP5hr+GuqKvKh4rZtPjWsZEyM1JK8mw4qGdKv6utuPe+KXW6sDpjzRyIVicy4oT0E9lqzvC3RNscNGHDFQ19E3roTyntEzYumm4fcsiS27nwzMOe2X146EohvVORJ8545ZVWPGqVdTivpM2jYfatqyuGQnvqhG2dUVCUSiUis5rnrcrCnKfhGUacN44ZMeGfTPptWvfJRutuzTPtmv4LPnoV/y04dddG8LVH9wJnBsoLHiK040cqMzFtTAON+6sjasdNZ036D94p6soIndXhd95/kQl9sJ3hMarHuv4vFWW9YcKExbEXnwhP5X0H9BUDEZSsVGFlfAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABcklEQVR42u3UTUtUYRjG8d/JUcdMSgvKlkFBwuyKgjZSm7Bv0EfIRbgIoXYtWhZFm0B6IVoHSRGigURT4FLKIAmTFi3EmTzGOJ3OTJthCOY5eGzTpmt1PS//m/vl4eHf6ojS32AXbEk9MLxTcFbVY4maGRd15cWKYk90GfXQmoaXhvKBu/0w1fKDbqib0519vdB2NRVHRZqouCYy6Y2aIU0VM6YtaoaD3FP/o6vdbvnos3fmrUilFlx1XNQJjoi9tS+Y12nXLWlK3Ayhl6VeO5BRVo+TPtiwp/MoMqHuq9GO/YJB5z3zy1O7QlEj53wRO9FalVxx34JlsYZNtw1kd3pExXMwKZH4bskrd407uN1MH6nq06+qrKQ31I5CENyvLtWnqGwxHDtU6LCzyn7aFDu2k8d+ScMYmLcSSjNLL6wrgjsSe/OmOuCMaVtgVcGhvOBh/T61/DeyRhACI+9bfkNDmrfCXmPtIfU4lf8n+K+2fgNhxWM+4qvskQAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABbUlEQVR42u3Uz0tUYRTG8c+dUiYXoTBS0UCLokAGchaKoYG6jzYughYRCf0HSRlt/BPaKLhxIbQz3BS0aBtulNkYRVERaThMGpYMM/dOiy7i5E3vbMVndd4f38M5z3t4Ofo6AQI33FZVFraGD6mLRMpWvPFU4XDkJBiQMSZvQKece8Y9Mq2gT7+Cj2pWffdZyXozfl/DYBwHrnih7odQpKLkq4qaUOSD083giLoHe9YdHnruiT5tAhlZeb3mNBSbwXZvrbt0oIm3/FRy6t+Dftu+GBQk+nDdgrpVF5NyjtqwY8FobNjffns89knotxm55GIyLpi1qaakJ96ZVFW1ZFI+sZY4O+RMqNjSi2GhV4oyaceh6Jd53BEZ+d+lpGzLll3Ge8GBTu9Tty3PkFW22Ap4V8NN8NK3PR4fqkUb8UNPiZxN22PWNa/tgDWBc2nBM7q8i+M10oPn2QU3RappO8wa07E72lfjP+JYregPWY1dxMJlzSgAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABbElEQVR42u3SMUiUYRgH8N93l3eGhR5kpTbUcmShDantLQ0RmTQ1GESjCNEU7Q1CUFONbSI4GDpVIg0RBLYLmSAGBYddhxlefvc59CHep+Z3u//pef7P+/+/z/O+D4f4h0CTIEntjLMIRXHeoseA89p1K3jrnlq916DLsrr0aJOx4JUJrR4adlJg3W9fZPUbML/zzhE1VX+t+mTKlK9CKyo2fXDfBQU5gReqztY3+9Kaok75OM8b8d6kqzLbZy765U1yyiE1o/99mkuWVPQm6bzPyq4n/WLkPLCm7NpexaJlG965o0O2rtJvXmRW937NnPJMSWTDkhm35ECvilWjCbNdOO6G52aVhOa0YkxVX/otOeax0BM8FTrX2IItmsOQyO1GhG3KxtHip9eNCIfV3ATTfmhOL5xUchQ8Eu03ZWYXc8QVH/0B39GVVnjCaQtx/A2daYVnBBbjuGzTetoJm91V2P6Y4kF7c4g9sAUpwVgy5zIcsgAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABa0lEQVR42u3SQUuUURjF8d91RmOCCCkNs0VhtIkiwUVuBJcFiVELaVHrojZFIbRoE7rwE/QJQnAXURg0gZULA5EWhagMlUVYMTBFYzPzvm0GkdF3eN17Vg+X87/ce57DrqDFaWe1NLNkZDcZWvW67pH3/qq6s9We1eWcB/JWfLVg3FFtrppXFfnttTGrZhqx2z5bFylb8dyUt8pKvogU3HVSuyBjWb4RrFgwYcRxGRD0mZR3w94NzxlV441gyUu5puHkzCrpaTweVfPCgGwCtsdTkVvbhT2qqGbZY/ecd2JTrsGgjyoeJi2j231v/BCJVcwZrp/f9M93Q0KznwQ5vUaM+WTdJfQoe+VI+qYcUPBOMCh2JblOW/XTBwcFa2JdO+lmu6Ip7LfmyU7Aa2IXETzzLWlN2z31gl+mEZtzSEdasFW/GX9AQXAsLdih02J9XkV3WvCwYKk+F9VU0kbT5rJ9G9eeSuzwrpL1H4CJXuazXeApAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABcklEQVR42u3SP2hTURTH8U9M+2zBUhtpFKpCEUFwUYQ66CI6denkn0GXDo4dFBwcdBKULgUHXR0d/IedO7nZRiwqqUgK0QxVqBW1kbzk6vIISemjz73f4XI55/zOPeeewzap5NpnZK8jCoKSZa3EHxlQNGbCmim/OqW9rnisZEWsJWgJ5k3Y6YSHquoagjXBtU5Zjyn3/FTxykdvVA0655KnvhvSUPJCRVlZ2YHuYu9rOLWhgYLbnrvjsFzSzDHBze6gQ1Z9diEJSOOBpqMbjad9EVsy7ayB9hudH3hZ05PNUg+6YVEsWLfgln0dvl3uanhvOK2YHUZNeuSd2DcnE9ukmmC2K1UKeWes+KAH1/1VcVE+61pMiw2L1LzWn1bgZoxaV9dnyFv17GtY9Nsz9Ppq9n/296pgHMypbjHfLl5a1QdmNO3O2mNkzJw/oCLvYFZh0R6fknsN+7MKR+SUk/sPTXHWDiPn27PLO559+Nu0+QdAfWMt9V6CeQAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABhklEQVR42u3Tv2tTURQH8E/aahvSqlSxtSK1k4OCJoiSQV30L1AQR906FaSgIDg5OImDIvYPUBQzqFBEVFzFIkIXBV3EH6QSCJi0NXkvz+UZlLwkbxX8Tt977v2ec7/nnss/g8E2G1UwLrDecSbTK8EBFS2Rmm/eeGDedBoZcwLXzLnpodeqAnU3ZPtfea+mRWNxjTFHLGpaMtHP43erZh32SgUNn9xVds4ePxTsN2nNT0MiUWcLLlpTNm+0Hbki1BIJtaxaseK5zUnW8646Ydllj+LMMwpqMrbLmzSt6JRS0tWHnfVFYMFIwu55LcXujdpqQeB6R3zcBx9t7D0WT1Tk/opNeKrl9O/lUKIwVDUY+99inxlFZ+Rccr/3q+5W81hGzh3rGprqXjjWfxxuaziEC0L3zDrafRD+xJS6kgyWvO9ixkBC7KSsWyJkVQXpv9pLn20AJeWYpai4Sd4zTfDWNlNphbvkvIv5VwN2pBXuxHLMa0KNtA6HHW93csTBxPb9R2/8ArZ1Zv02+rzDAAAAAElFTkSuQmCC","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABiElEQVR42u3Uv2tTURQH8M+rJakOCkUUtMRAIKJCkVrq0jooSBF0qAiKoJurkzi4OamLlC6O/gEtFAfRWSG6RNEqYgd/DSqIQRtrX9K85+CjpK15eS5Ofqfz/XK/99x7zrmXf40NbXGg7Lx+dfW/22SjT0KxhocuGhQkek834xahaWfd9l5T032jK+ZUBB74rIQ+o276IXRt1WU6Ytw3j21LWNEdkSvZcp4TemZXwvPuaRjMVqIzQk/tT1hB3WvXnbKve5GOW/DFoYSdMCcSWVZ1QUEuzTrsrZq9K70umnDVR5GmD4bTrEMW3VqjbXbSpNgk9HYwPvfVToG4Tftuxg7MpWU8reXyGq3HhLonNv1uwJ9QULFoRE3ZMTkty/KOOmzeuDed801ZcgQjFkRisVhL3Q39accs+mlagFk1YwbsNqSsr1sfL4mMgZcq2R9XoGo+Ge2KV52WrR+j7fa4qwUeKdma1ViS8yKJ3+ntVI71xgEt1SReEmlkvWPegbYhO5jtD/iPVfgFsQtkc4Z61bMAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABe0lEQVR42u3Tu2uTURzG8c9powUlpYPiUK1aFVKk3larLoKriLObm/+Amzg4VBC6OEjtRScVKYiDk+CgEO8aCrUgog5FROkt1SR9E5dDbauvvgFHn+k5P/jyux7+qbqNGrStefCqujmzTmlpDnzioT1KEtd0aM0OFr0VdBjxzXu92cF+ib3gmBlTdmcFD6i6FP1RXzzSlg0M7prVFV/nNBzJmnO/iitxLNstuJwVDO5YsA/kFE3pFrKhXT67Ff1xZWVDNmcBW7z0NGYJet1Q8dXJv+c9rGZ42eUEfSbUnLHmT1iPjz7pXBXd5J5FD2xNw9o9N68PtK2413X6fXc/reABNaeRd920SRftjKvJOWHGzd9jO1TcFjAgMaaoJjFh2Khn6t6llXpW3SEEJS8EQY8LXps3bdJ5G9PW8MobrQjGFZdNNW/9z35//ahbFIxJ0DBul1yMN8wpq6eDBTml6D9ol08rbLU6VT2OvqxqMet5r1VY8hsc9F/N6wc9QWSZXEwo1AAAAABJRU5ErkJggg==","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABeUlEQVR42u3Tv0uVURzH8de5j0VGvyySfhFOQdgPiiCkWhpscLWhxaH+DgenaIhsyHaXIIyGIogKEpOi5YJGoYuIoJIoGmXofe5TyyFM78N9bnOf6XMO3zfn++uQr0TJP6jNO190NYoFb/ww65uOxsCj1gxo99Wsk42Al2Vu4pIFc05vDcgrf5sgxajrdhqyv+iLh6y7F323VH9RsGTKqBAb9daCvcVSzQw76xj45ZkD0dcFGdCsJ/ppQVvRZLebNBKTPWLRvJ5im1Ty0UQEuWpC1QsH64OdUg83nHe7Y92Heuh582Y2BQW3rHmtOR9rMWnJBbDjr8p6ZZ7YlQf2q7iBFo+t+KxPqyRWflvF89ptOiH1CNxX9VRZ1bK72iWCVmN+2lcL7JXpQDCuLEhc81JFasqYFZkHQqgxhnGcURV88t3FeHtOtytKpg16Ja2VaEVf9EMWNeWNebNOSZT/rNqevA5uBQ9b9T76Vams+I4e3/ArO/1X4/oNDXlgIBK7/8oAAAAASUVORK5CYII=","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAQAAADYBBcfAAABe0lEQVR42u3SvWtTcRTG8U/Sl6BVsYolpiAUSpaixaEu7SBKBnER1NFJN3GQDoKzuirdLCgIXUqhpdg/QIwgSIcUITg4mKmDraZY+pLce+tyCZoXeuPsMz3nx/nynN/h0Fkpaf+gkxZ9da978JVARd217rBTtiwZtm5TvhuwIHIHk76rGE2K9bnpQAFctm3VkeaW9nuLbCIL3nnoovtJM4fsm4l9j7Ky3iSJbKiYiptDReeah+0ERlacNx5XVRlnkw47LvQk9hds+2FaX7Jf7phtVFesOlCUOxycFrn7R53xSM2Xw9AJvxQdbTr6W/Z9MNAZO61sQx5pub8aHwgtd0ZnBG5j2Ht1VW9caqQ+FViQaoeNqpsHL9U8t2BXYMV1A3pklewZbAc+FpkCn30CeS9sifz0zY7Ia6nWyLSSfmNCrKmZiN+zbig4bt1by+qteSNqnsV+TlWm/RpaT25Mr1LsK445kRTM2fMx9rsCYdIb7TfS8Gdc9V/d6zfIUWKkDOfXNwAAAABJRU5ErkJggg=="];

		// 转身 to the beat: dsh-motion's official "sway" loop (the tail turning from side-on to face the viewer and back),
		// played one turn per beat with the front-facing, flukes-open pose on the beat. For lively songs (mood C).
		// vendor/sway-frames.js (frames 27-43 of the loop), vendor/rig-model.js and vendor/surface.js must be loaded first.
		//
		// The official loop is raster frames, not the rig, so it cannot start from the resting icon on its own. Like
		// dsh-motion it gets there on the rig: the resting pose turns into a pose fitted to frame 28 (dsh-motion's HANDOFF.sway,
		// made with its tools/fit-official.html), cross-fades into the real frame, plays, and on the way out cross-fades
		// from a side-on frame into the pose fitted to frame 27 and turns back to rest.
		// It never stands still: the turn into the loop starts at once and takes as long as it needs to reach frame 28 just
		// as the beat brings the loop there (SW_RIG_MIN .. SW_RIG_MIN + one beat), and while the tail turns in or out on
		// the rig the caller keeps the groove moving on top of the pose (makeGroove's base).
		//
		// API
		//   const sway = makeSwayBeat();
		//   sway(dt, clk, want)   clk = what makeBeatClock().step returned; want = keep playing. Returns a step:
		//                         { stage: 'in' | 'play' | 'fade' | 'out', pose?: the rig pose to draw (with the groove on it),
		//                           raster?: { a, b, w, alpha, fit } the real frames, tailAlpha?: the rig outline's opacity },
		//                         or null once it has turned back to rest and is not wanted.
		//   swayImages()          the frames as images (loaded once)
		//   swDrawRaster(ctx, r, color, box)   draws fr.raster the way dsh-motion draws its official frames

		const SW_TURN = 14.5;          // frames per turn of the loop (side 28 -> front -> side 42.5)
		const SW_BEAT_F = 36.6;        // the front-facing frame, put on the beat
		const SW_ENTER_F = 28;         // the hand-off frame (dsh-motion HANDOFF.sway.k)
		const SW_RIG = 0.46, SW_FADE = 0.1;          // dsh-motion RIG_DUR / FADE (the turn back out, the cross-fades)
		const SW_RIG_MIN = 0.36;                      // the quickest turn in
		const SW_FIT = { s: 1.14, x: -0.25, y: 2 };  // dsh-motion OFF_FIT.sway: the official frames onto the icon's size
		const SW_K = 1.75;                            // viewBox unit in canvas px (dsh-motion CV_K)
		const SW_POSE = {
		  in: { yaw: -0.715, pitch: -0.521, rollB: -0.333, rollT: 0.353, twist: -0.198, flexP: 0.057, dihed: 0.086, curl: -0.015, asym: -0.169, tx: -0.051, ty: -0.017, sx: 1.082, sy: 1.076, ang: 0.043 },
		  out: { yaw: -0.715, pitch: -0.521, rollB: -0.291, rollT: 0.353, twist: -0.05, flexP: 0.048, dihed: 0.086, curl: -0.062, asym: -0.096, tx: -0.023, ty: -0.017, sx: 1.065, sy: 1.076, ang: 0.043 },
		};
		// the fitted poses moved with the frames (as dsh-motion's FITTED)
		for (const d of ['in', 'out']) {
		  const F = SW_POSE[d], { s, x, y } = SW_FIT;
		  SW_POSE[d] = { ...F, sx: F.sx * s, sy: F.sy * s, tx: F.tx * s + x / SW_K, ty: F.ty * s + y / SW_K };
		}
		const swSmoother = (k) => k * k * k * (k * (k * 6 - 15) + 10);

		let swImgs = null;
		function swayImages() {
		  if (!swImgs) swImgs = SWAY_FRAMES.map((src) => { const im = new Image(); im.src = src; return im; });
		  return swImgs;
		}

		/** the rig between rest (k = 0) and the fitted pose of the hand-off d (k = 1) */
		function swRigPose(d, k) {
		  const R = sfRestPose(), F = SW_POSE[d], p = { ...R };
		  for (const key in F) p[key] = (R[key] ?? 0) + (F[key] - (R[key] ?? 0)) * k;
		  return p;
		}

		function makeSwayBeat() {
		  const imgs = swayImages();
		  let state = 'idle', U = 0, prev = null, debt = 0;
		  let t = 0, inStart = 0, inLen = 1, inU = 0, fPrev = 0;
		  // the loop's frame at beat-time U: front-facing on every beat, wrapped into 28 .. 42.5
		  const frameAt = (V) => { const f = SW_BEAT_F - SW_ENTER_F + SW_TURN * V; return SW_ENTER_F + (f - SW_TURN * Math.floor(f / SW_TURN)); };
		  // beat-time (mod 1) at which the loop is at the hand-off frame
		  const ENTER_U = (((SW_ENTER_F - SW_BEAT_F) / SW_TURN) % 1 + 1) % 1;
		  const frac = (v) => v - Math.floor(v);

		  function raster(f, alpha) {
		    const i = Math.floor(f), w = f - i, at = (n) => imgs[Math.max(0, Math.min(imgs.length - 1, n - SWAY_FIRST))];
		    return { a: at(i), b: at(i + 1), w, alpha, fit: SW_FIT };
		  }

		  return function sway(dt, clk, want) {
		    // own beat counter, as in makeGroove: follows the clock's phase, paying off its corrections over a moment
		    if (prev !== null) {
		      let d = clk.phase - prev; d -= Math.round(d);
		      const run = dt / clk.period;
		      debt += d - run; debt -= Math.round(debt);
		      const pay = debt * (1 - Math.exp(-dt / 0.1));
		      debt -= pay; U += run + pay;
		    } else U = (clk.index || 0) + clk.phase;
		    prev = clk.phase;
		    t += dt;

		    if (state === 'idle') {
		      if (!want) { prev = null; return null; }
		      // turn in now, slowly enough to reach the hand-off pose just as the loop comes round to frame 28
		      const min = SW_RIG_MIN / clk.period;
		      state = 'in'; inStart = U; inLen = min + frac(ENTER_U - U - min); inU = 0;
		    }
		    if (state === 'in') {
		      inU = Math.max(inU, sfClamp((U - inStart) / inLen));      // never backwards, whatever the clock corrects
		      if (inU < 1) return { stage: 'in', pose: swRigPose('in', swSmoother(inU)) };
		      state = 'play'; t = 0; fPrev = frameAt(U);
		    }
		    if (state === 'play') {
		      const f = frameAt(U);
		      // leave on a side-on frame, where the loop wraps round (42.5 -> 28)
		      if (!want && f < fPrev) { state = 'fade'; t = 0; }
		      fPrev = f;
		      if (state === 'play') {
		        const a = sfClamp(t / SW_FADE);                     // just arrived: the fitted pose fades into the real frame
		        return a < 1 ? { stage: 'play', pose: swRigPose('in', 1), tailAlpha: 1 - a, raster: raster(f, a) }
		          : { stage: 'play', raster: raster(f, 1) };
		      }
		    }
		    if (state === 'fade') {
		      const a = 1 - sfClamp(t / SW_FADE);
		      if (a > 0) return { stage: 'fade', pose: swRigPose('out', 1), tailAlpha: 1 - a, raster: raster(frameAt(U), a) };
		      state = 'out'; t = 0;
		    }
		    if (state === 'out') {
		      const u = sfClamp(t / SW_RIG);
		      if (u < 1) return { stage: 'out', pose: swRigPose('out', 1 - swSmoother(u)) };
		      state = 'idle'; prev = null;
		      return null;
		    }
		    return null;
		  };
		}

		// ---------------------------------------------------------------- drawing the real frames (own canvas)
		// As dsh-motion's drawFrames: each 28 px alpha mask is filled with the colour (twice, the official frames came out
		// of a video lighter than the built-in ones), two neighbours cross-faded, then scaled about the tail's base onto the
		// icon and cut at the waterline. box = the canvas offset of the 28 px frame (dsh-motion CV_BOX).
		let swScratch = null;
		function swDrawRaster(ctx, r, color, box) {
		  if (!r || r.alpha <= 0.002) return;
		  if (!swScratch) swScratch = [0, 1, 2].map(() => { const c = document.createElement('canvas'); c.width = c.height = 28; return c.getContext('2d'); });
		  const [xA, xB, xM] = swScratch;
		  const tint = (x, img) => {
		    x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1; x.clearRect(0, 0, 28, 28);
		    if (!img || !img.complete || !img.naturalWidth) return false;
		    x.drawImage(img, 0, 0); x.drawImage(img, 0, 0);
		    x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, 28, 28);
		    x.globalCompositeOperation = 'source-over';
		    return true;
		  };
		  if (!tint(xA, r.a)) return;
		  let src = xA.canvas;
		  if (r.b && r.w > 0.01 && tint(xB, r.b)) {
		    xM.globalCompositeOperation = 'source-over'; xM.globalAlpha = 1; xM.clearRect(0, 0, 28, 28);
		    xM.globalAlpha = 1 - r.w; xM.drawImage(xA.canvas, 0, 0);
		    xM.globalCompositeOperation = 'lighter'; xM.globalAlpha = r.w; xM.drawImage(xB.canvas, 0, 0);
		    xM.globalCompositeOperation = 'source-over'; xM.globalAlpha = 1;
		    src = xM.canvas;
		  }
		  const ax = box + RIG_MODEL.base[0] * SW_K, ay = box + SF_WATER * SW_K, { s, x, y } = r.fit;
		  ctx.save();
		  ctx.setTransform(1, 0, 0, 1, 0, 0);
		  ctx.beginPath(); ctx.rect(0, 0, ctx.canvas.width, ay); ctx.clip();
		  ctx.globalAlpha = r.alpha;
		  ctx.setTransform(s, 0, 0, s, ax + x - s * ax, ay + y - s * ay);
		  ctx.drawImage(src, box, box);
		  ctx.restore();
		}

		// The whale tail in the running indicator, moving to the beat of the music. The motion itself is in groove.js
		// (makeBeatClock: the beat period and phase learned from the kicks; makeGroove: the flukes' and whole tail's motion on the
		// dsh-motion rig, vendor/rig-model.js + vendor/surface.js). This file puts it on screen:
		//   - with dsh-motion installed, as its guest loop (globalThis.__dshWhaleGuest): dsh-motion hands the tail over at
		//     the resting pose between two of its loops and takes it back the same way, so neither change shows;
		//   - without it, on a canvas of our own laid over the built-in icon, the same size and place dsh-motion uses.
		// It never waits at rest: when the music stops, or its beat goes unclear (a quiet intro or bridge), the motion dies
		// away quickly and the tail goes back to dsh-motion's own loops (or DSH's own icon), to be taken again once the beat
		// is back. A song change is the exception: the tail sways on lightly through the gap at the last tempo and moves over
		// to the next song's beat as it comes in. Lively songs (mood C, measured by the host) get dsh-motion's 转身 instead, one turn per beat
		// (swaybeat.js); between the two, the groove dies away (or comes in) on the tail while it turns into (or out of) it.
		const TAIL_KIND = 'rotate', TAIL_SWAY = 'whip';   // the three fluke moves in turn, the whole tail swinging side to side
		const BEAT_LATENCY = 0.08;          // seconds from a kick in the speakers to its event reaching the page
		const TAIL_K = 1.75, TAIL_BOX = 10, TAIL_SIZE = 48;   // dsh-motion's canvas geometry (viewBox unit = 1.75 px)
		const TAIL_CSS = `
		[data-chat-running] [class*="runningIcon"].dshmu-tail, [data-dshmu-pv-running] [class*="runningIcon"].dshmu-tail { overflow: visible !important; contain: none !important; }
		[data-chat-running] [class*="runningIcon"].dshmu-tail > [class*="runningWhale"], [data-dshmu-pv-running] [class*="runningIcon"].dshmu-tail > [class*="runningWhale"] { display: none !important; }
		.dshmu-whale { position: absolute; left: -35.7143%; top: -35.7143%; width: 171.4286%; height: 171.4286%; pointer-events: none; }
		`;

		function createTail(wanted, mood = () => null, carried = null) {
		  const clock = makeBeatClock();
		  if (carried) { clock.load(carried.clock); }   // the plugin reloaded: go on with the beat it had
		  const motion = makeGroove(TAIL_KIND, TAIL_SWAY);
		  const sway = typeof makeSwayBeat === 'function' ? makeSwayBeat() : null;
		  let beating = false, swaying = false, carry = carried?.carry ?? 0, clockAt = carried?.clockAt ?? -1, disposed = 0;
		  const now = () => performance.now() / 1000;
		  // The clock runs on the wall clock, whether or not a whale is on screen, so a whale shown again (another session,
		  // the AI starting again) picks up on the beat where the music is.
		  function clockNow() {
		    const t = now(), dt = clockAt < 0 ? 0 : Math.min(t - clockAt, 60);
		    clockAt = t;
		    return clock.step(dt, t);
		  }
		  const SONG_CARRY = 12;              // seconds the tail sways on between two songs, waiting for the next one's beat
		  const confident = () => clockNow().conf > 0.3 || now() < carry;

		  // One step of the motion; null once it is back at rest with no clear beat. raster: the one drawing it can draw
		  // the official frames (our own canvas; dsh-motion from the version that sets __dshWhaleRaster)
		  function frame(dt, raster = true) {
		    const clk = clockNow();
		    const on = wanted(), t = now();
		    if (on && clk.conf > 0.3) beating = true;               // a little hysteresis, so a missed kick does not let go
		    else if (!on || (clk.conf < 0.15 && t >= carry)) beating = false;
		    // between two songs the beat is gone for a while: sway on lightly at the last tempo until the next song's kicks
		    // set the clock again (its period glides over to the new tempo, so the motion follows smoothly)
		    const light = beating && t < carry && clk.conf < 0.3;
		    const lively = !!sway && raster && beating && !light && mood() === 'C';
		    const step = swaying || lively ? sway(dt, clk, lively) : null;
		    swaying = !!step;
		    // the groove: full while it plays on its own; dying away while the tail turns into the 转身 and gone while that
		    // plays; coming back in on the tail as it turns back out, if the beat goes on. It always counts the beats, so
		    // it picks up on the beat again.
		    const g = step ? step.stage === 'out' && beating : beating;
		    const fr = motion(dt, { ...clk, conf: g ? (light ? 0.5 : 1) : 0, tau: g ? (light ? 1 : 0.3) : 0.15 }, step?.pose ?? null);
		    if (step) {
		      if (!step.pose) fr.tail = null;
		      fr.raster = step.raster ?? null;
		      fr.tailAlpha = step.tailAlpha ?? 1;
		      return fr;
		    }
		    return !beating && motion.resting() ? null : fr;
		  }
		  // dsh-motion draws a whale in every running indicator, and each one asks for a frame: with two sessions at work
		  // (split view) that is two calls per screen refresh. Step once per refresh and hand every whale the same picture
		  // (a copy each: dsh-motion takes a frame apart as it draws it).
		  // The same refresh: the same animation-frame time, and asked within a few milliseconds (a stale timeline time,
		  // as in a page that gets no animation frames, never holds the motion).
		  let shared = { stamp: null, at: -1e9, fr: null };
		  const guest = {
		    wants: () => wanted() && confident(),
		    frame: (dt) => {
		      // replaced by a new instance (the plugin reloading): a whale still playing this one goes on with that one's
		      // frames; until it is there, this one keeps going on its own for a moment
		      if (disposed) {
		        const next = globalThis.__dshWhaleGuest;
		        if (next && next !== guest) return next.frame(dt);
		        if (now() - disposed > 3) return null;
		      }
		      const stamp = document.timeline?.currentTime ?? null, at = performance.now();
		      if (stamp === null || stamp !== shared.stamp || at - shared.at > 12) shared = { stamp, at, fr: frame(dt, !!globalThis.__dshWhaleRaster) };
		      return shared.fr && Object.assign(sfEmptyFrame(), shared.fr);
		    },
		  };
		  globalThis.__dshWhaleGuest = guest;

		  // ---------------------------------------------------------------- our own canvas, when dsh-motion is not there
		  const own = new Map();            // icon host -> { canvas, ctx }
		  let raf = 0, last = 0;
		  const style = document.createElement('style');
		  style.dataset.plugin = 'dsh-whale-music';
		  style.textContent = TAIL_CSS;
		  document.head.append(style);

		  function tick(t) {
		    raf = 0;
		    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
		    last = t;
		    const hosts = [...document.querySelectorAll(':is([data-chat-running], [data-dshmu-pv-running]) [class*="runningIcon"]')]
		      .filter((h) => !h.querySelector('.dshm-whale'));          // dsh-motion draws this one; it asks us as its guest
		    const active = own.size > 0 || (hosts.length && guest.wants());
		    const fr = active ? frame(dt) : null;
		    for (const h of hosts) {
		      if (fr && !own.has(h)) {
		        const canvas = document.createElement('canvas');
		        canvas.className = 'dshmu-whale';
		        canvas.width = canvas.height = TAIL_SIZE;
		        h.classList.add('dshmu-tail');
		        h.append(canvas);
		        own.set(h, { canvas, ctx: canvas.getContext('2d') });
		      }
		      const o = own.get(h);
		      if (!o) continue;
		      if (!fr) { o.canvas.remove(); h.classList.remove('dshmu-tail'); own.delete(h); continue; }
		      o.ctx.setTransform(1, 0, 0, 1, 0, 0);
		      o.ctx.clearRect(0, 0, TAIL_SIZE, TAIL_SIZE);
		      const color = getComputedStyle(h).color;
		      if (fr.raster) swDrawRaster(o.ctx, fr.raster, color, TAIL_BOX);
		      o.ctx.setTransform(TAIL_K, 0, 0, TAIL_K, TAIL_BOX, TAIL_BOX);
		      sfDraw(o.ctx, fr, color, fr.tailAlpha ?? 1);
		    }
		    for (const [h, o] of own) if (!h.isConnected) { o.canvas.remove(); own.delete(h); }
		    if (own.size || (hosts.length && wanted())) raf = requestAnimationFrame(tick);
		    else last = 0;
		  }
		  const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };

		  return {
		    beat(strength) { clockNow(); clock.beat(now() - BEAT_LATENCY, strength); kick(); },
		    // the song changed: keep the tail going through the gap, and let the next song's kicks set the tempo afresh
		    songChange() { if (beating) carry = now() + SONG_CARRY; clock.retune(); kick(); },
		    kick,
		    save: () => ({ clock: clock.save(), clockAt, carry }),
		    dispose() {
		      disposed = now();
		      if (globalThis.__dshWhaleGuest === guest) delete globalThis.__dshWhaleGuest;
		      if (raf) cancelAnimationFrame(raf);
		      for (const [h, o] of own) { o.canvas.remove(); h.classList.remove('dshmu-tail'); }
		      own.clear();
		      style.remove();
		    },
		  };
		}

		// While the composer row shows a lyric, DSH's context meter (a ring, ContextMeter in dsh-client-ui-conversation) is
		// hidden with the other readings. This keeps the context usage in sight as a glowing line on the composer card's
		// bottom edge, centred, filled from the left by the used share. Hovering the row brings the readings back, and the line
		// turns back into the ring.
		// The motion (sample H in tools/samples/context-line.html): the used arc is a thread on a spool. Its 0% end leaves the
		// ring at 12 o'clock, climbs a short smooth curve onto the card edge and runs left along it; the rest of the arc
		// unwinds after it and the line stretches to its length on the edge. The unused part of the ring fades in place.
		// The bar is centred under the card and ends where the climb meets the edge, so its right end only ever moves left.
		const CTX_R = 5.5, CTX_CIRC = 2 * Math.PI * CTX_R, CTX_MS = 480;

		function createContextLine(reduced, { pct: carriedPct } = {}) {
		  const NS = 'http://www.w3.org/2000/svg';
		  const lines = new Map();            // dock element -> its line
		  let ids = 0;
		  // A composer DSH rebuilt while the song played on (another session, back from another page, the plugin reloading)
		  // shows the line straight away instead of playing the ring-to-line motion again; the bar slides from the share the
		  // last one showed to this session's.
		  let lastPct = carriedPct;
		  const clamp01 = (x) => Math.max(0, Math.min(1, x));
		  const seg = (t, a, b) => clamp01((t - a) / (b - a));
		  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
		  const out3 = (x) => 1 - Math.pow(1 - x, 3);
		  const pathOf = (list) => (list.length ? 'M' + list.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L') : '');

		  function lineFor(dock) {
		    let ln = lines.get(dock);
		    if (ln) return ln;
		    const svg = document.createElementNS(NS, 'svg');
		    svg.setAttribute('class', 'dshmu-ctx');
		    svg.setAttribute('aria-hidden', 'true');
		    const id = `dshmu-ctx-${++ids}`;
		    svg.innerHTML = `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse"><stop offset="0" class="dshmu-ctx-stop" stop-opacity="0"/>` +
		      `<stop offset="1" class="dshmu-ctx-stop" stop-opacity="1"/></linearGradient></defs>` +
		      '<path class="dshmu-ctx-track"/><path class="dshmu-ctx-bar"/><path class="dshmu-ctx-gray"/>' +
		      `<path class="dshmu-ctx-glow" style="stroke:url(#${id})"/>`;
		    const [ring, bar, gray, glow] = svg.querySelectorAll('path');
		    ln = { svg, grad: svg.querySelector('linearGradient'), ring, bar, gray, glow, t: 0, from: 0, target: 0, start: 0, g: null, size: '' };
		    lines.set(dock, ln);
		    return ln;
		  }

		  /** The ring, the readings row and the card edge, laid out as on hover (so the ring is where it will be shown). */
		  function measure(dock) {
		    const root = dock.parentElement, card = dock.previousElementSibling;
		    const button = dock.querySelector(':scope > :not([data-slot]) button[aria-haspopup="dialog"]');
		    const ring = button?.querySelector('svg');
		    const pct = Number(/(\d+(?:\.\d+)?)\s*%/.exec(button?.textContent ?? '')?.[1]);
		    if (!root || !card || !ring || !Number.isFinite(pct)) return null;
		    dock.setAttribute('data-dshmu-measure', '');
		    try {
		      const o = root.getBoundingClientRect(), c = card.getBoundingClientRect(), r = ring.getBoundingClientRect();
		      // the line is drawn in the root's own px: a scaled copy (the settings page's preview) measures smaller on screen
		      const k = root.offsetWidth && Math.abs(o.width / root.offsetWidth - 1) > 0.02 ? o.width / root.offsetWidth : 1;
		      let left = Infinity, right = -Infinity;
		      // DSH's readings and meter (an entry sits in [data-slot], and since DSH 0.3 in a [data-slot-item] inside it too)
		      for (const e of dock.querySelectorAll(':scope > :not([data-slot]), :scope > [data-slot] > :not(.dshmu-strip, [data-slot-item]), :scope > [data-slot] > [data-slot-item] > :not(.dshmu-strip)')) {
		        const b = e.getBoundingClientRect();
		        if (b.width) { left = Math.min(left, b.left); right = Math.max(right, b.right); }
		      }
		      if (!r.width || right <= left) return null;
		      const L = right - left;
		      return { cx: (r.left + r.width / 2 - o.left) / k, cy: (r.top + r.height / 2 - o.top) / k, x0: (c.left + c.width / 2 - L / 2 - o.left) / k,
		        y: (c.bottom - o.top) / k, L: L / k, pct: Math.max(0, Math.min(1, pct / 100)) };
		    } finally { dock.removeAttribute('data-dshmu-measure'); }
		  }

		  function draw(ln) {
		    const { g: g0, t } = ln, pct = g0.pct;
		    if (t <= 0) { for (const p of [ln.ring, ln.bar, ln.gray, ln.glow]) p.setAttribute('d', ''); return; }
		    // The climb: a quintic from the ring's 12 o'clock to the edge that leaves with the ring's curvature and meets the
		    // edge with none. Positions are lengths w along ring (w <= 0), climb (0..C) and edge (beyond C, heading left).
		    const A = pct * CTX_CIRC, top = g0.cy - CTX_R, h = Math.max(1, top - g0.y), wS = Math.max(16, 2.3 * h), ex = g0.cx - wS;
		    const mid = g0.x0 + g0.L / 2, half = Math.max(20, Math.min(g0.L / 2, ex - mid));
		    const g = { ...g0, x0: mid - half, L: 2 * half };
		    const M = 48, bz = [], cum = [0];
		    for (let i = 0; i <= M; i++) {
		      const k = i / M, k2 = k * k, k3 = k2 * k, k4 = k3 * k, k5 = k4 * k;
		      bz.push([g.cx - wS * k, top + (g.y - top) * (10 * k3 - 15 * k4 + 6 * k5) + wS * wS / CTX_R * (0.5 * k2 - 1.5 * k3 + 1.5 * k4 - 0.5 * k5)]);
		      if (i) cum.push(cum[i - 1] + Math.hypot(bz[i][0] - bz[i - 1][0], bz[i][1] - bz[i - 1][1]));
		    }
		    const C = cum[M];
		    const at = (w) => {
		      if (w <= 0) { const th = -w / CTX_R; return [g.cx + CTX_R * Math.sin(th), g.cy - CTX_R * Math.cos(th)]; }
		      if (w >= C) return [ex - (w - C), g.y];
		      let i = 1; while (cum[i] < w) i++;
		      const k = (w - cum[i - 1]) / (cum[i] - cum[i - 1]);
		      return [bz[i - 1][0] + (bz[i][0] - bz[i - 1][0]) * k, bz[i - 1][1] + (bz[i][1] - bz[i - 1][1]) * k];
		    };
		    const span = (a, b) => {
		      if (b <= a) return [];
		      const out = [], hi = Math.min(b, C);
		      if (a < hi) { const n = Math.ceil((hi - a) / 0.6); for (let i = 0; i <= n; i++) out.push(at(a + (hi - a) * i / n)); }
		      else out.push(at(a));
		      if (b > C) out.push(at(b));
		      return out;
		    };
		    const WH = C + ex - g.x0, TF = C + ex - (g.x0 + pct * g.L);   // where head and tail end up
		    const ta = 0.08 + 0.32 * pct;                                // the tail is on the edge by here
		    const hTa = Math.min(WH * out3(ta), C + pct * g.L);          // the head never runs further than the bar is long
		    let grayPts, glowPts;
		    if (t < ta) {
		      const H = hTa * out3(t) / out3(ta), T = -A + (A + C) * Math.pow(t / ta, 1.5);
		      grayPts = span(T, Math.min(H, C)); glowPts = span(Math.max(T, 0), H);
		    } else {
		      const r = out3((t - ta) / (1 - ta)), H = hTa + (WH - hTa) * r, T = C + (TF - C) * r;
		      grayPts = []; glowPts = [[ex - (T - C), g.y], [ex - (H - C), g.y]];
		    }
		    // the thread lights up as it climbs: gray on the ring, full glow on the edge
		    for (const [k, v] of Object.entries({ x1: 0, x2: 0, y1: top, y2: g.y + 0.3 * h })) ln.grad.setAttribute(k, v.toFixed(2));
		    const circle = [];
		    for (let i = 0; i <= 64; i++) { const th = 2 * Math.PI * i / 64; circle.push([g.cx + CTX_R * Math.sin(th), g.cy - CTX_R * Math.cos(th)]); }
		    ln.ring.setAttribute('d', pathOf(circle)); ln.ring.style.opacity = String(1 - ease(seg(t, 0, 0.35)));
		    ln.bar.setAttribute('d', pathOf([[g.x0, g.y], [g.x0 + g.L, g.y]])); ln.bar.style.opacity = String(ease(seg(t, 0.15, 0.7)));
		    ln.gray.setAttribute('d', pathOf(grayPts));
		    ln.glow.setAttribute('d', pathOf(glowPts));
		  }

		  /**
		   * Called every frame for each composer row: `line` is true while the row shows the lyric and is not hovered;
		   * `still`: this composer was just rebuilt while the music went on, so the line is already there (no motion in).
		   * Returns true while a transition is running (the caller keeps its frame loop going).
		   */
		  function update(dock, line, still = false) {
		    if (!dock?.isConnected) return false;
		    const ln = lineFor(dock);
		    if (still) ln.still = true;
		    const root = dock.parentElement;
		    const target = line ? 1 : 0;
		    const now = performance.now();
		    if (target !== ln.target) {
		      // DSH leaves the meter out while it shows other readings (and before a model reports a capacity): look again later
		      if (target === 1 && now < (ln.retry ?? 0)) return false;
		      const g = measure(dock);
		      if (!g && target === 1) { ln.retry = now + 500; return false; }
		      if (g) ln.g = g;
		      if (target === 1 && !ln.shown && ln.still) {                             // carried over from the previous composer
		        ln.t = 1; ln.want = ln.g.pct; ln.g = { ...ln.g, pct: lastPct ?? ln.g.pct };   // the bar slides from the old share
		      }
		      ln.still = false;
		      ln.from = ln.t; ln.target = target; ln.start = now;
		    }
		    if (!ln.g) return false;
		    // follow layout changes (window resize, the context share moving) while the line shows
		    const size = `${root.clientWidth}x${root.clientHeight}`;
		    if (ln.t === ln.target && ln.target === 1 && size !== ln.size) {
		      const g = measure(dock);
		      if (g) { ln.want = g.pct; ln.g = { ...g, pct: ln.g.pct }; }   // new layout, but the bar's length still slides
		    }
		    if (ln.t === 1 && ln.target === 1) {
		      const button = dock.querySelector(':scope > :not([data-slot]) button[aria-haspopup="dialog"]');
		      const pct = Number(/(\d+(?:\.\d+)?)\s*%/.exec(button?.textContent ?? '')?.[1]) / 100;
		      if (Number.isFinite(pct)) ln.want = pct;
		      // the bar's length follows the share smoothly
		      if (ln.want !== undefined && Math.abs(ln.want - ln.g.pct) > 0.0005) {
		        const k = reduced.matches ? 1 : 1 - Math.exp(-(now - (ln.last ?? now)) / 90);
		        ln.g = { ...ln.g, pct: ln.g.pct + (ln.want - ln.g.pct) * k };
		        if (Math.abs(ln.want - ln.g.pct) <= 0.0005) ln.g = { ...ln.g, pct: ln.want };
		      }
		      lastPct = ln.g.pct;
		    }
		    ln.last = now;
		    ln.size = size;
		    if (ln.t !== ln.target) {
		      const span = Math.abs(ln.target - ln.from) * CTX_MS;
		      const k = reduced.matches || !span ? 1 : clamp01((now - ln.start) / span);
		      ln.t = ln.from + (ln.target - ln.from) * k;
		      if (k >= 1) ln.t = ln.target;
		    }
		    if (ln.t > 0) ln.shown = true;
		    if (ln.t > 0) {
		      if (ln.svg.parentNode !== root) { root.setAttribute('data-dshmu-ctx-root', ''); root.append(ln.svg); }
		      dock.setAttribute('data-dshmu-ctx', '');           // DSH's own ring stays hidden while ours is drawn
		    } else {
		      ln.svg.remove();
		      dock.removeAttribute('data-dshmu-ctx');
		    }
		    if (ln.t !== ln.drawnT || ln.g !== ln.drawnG) { draw(ln); ln.drawnT = ln.t; ln.drawnG = ln.g; }
		    return ln.t !== ln.target || (ln.t === 1 && ln.want !== undefined && ln.want !== ln.g.pct);
		  }

		  function forget(dock) {
		    const ln = lines.get(dock);
		    if (!ln) return;
		    ln.svg.parentNode?.removeAttribute?.('data-dshmu-ctx-root');
		    ln.svg.remove();
		    dock.removeAttribute('data-dshmu-ctx');
		    lines.delete(dock);
		  }

		  function dispose() {
		    for (const dock of [...lines.keys()]) forget(dock);
		    document.querySelectorAll('[data-dshmu-ctx-root]').forEach((e) => e.removeAttribute('data-dshmu-ctx-root'));
		  }

		  return { update, forget, dispose, pct: () => lastPct };
		}

		// The capsule's beat bars and the note shown on it without a cover; shared with island.js when that is built in.
		const ICON_NOTE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 11.5V3.8l6-1.3v7.4"/><circle cx="5" cy="11.6" r="1.6"/><circle cx="11" cy="10" r="1.6"/></svg>';

		/** Beat bars: each beat makes every bar jump, a little after one another; between beats they breathe a little. */
		function createBars(els) {
		  const env = els.map(() => 0), kicks = [];
		  return {
		    copy(from) { from.forEach((e, k) => { if (k < env.length) env[k] = Math.max(0, Math.min(1, (parseFloat(e.style.height) - 3) / 9 || 0)); }); },
		    beat(s) { const now = performance.now(); els.forEach((_, k) => kicks.push({ k, at: now + k * 32, v: Math.min(1, 0.35 + 0.65 * s) * (0.7 + Math.random() * 0.3) })); },
		    step(dt, playing) {
		      const now = performance.now();
		      for (let i = kicks.length - 1; i >= 0; i--) if (kicks[i].at <= now) { env[kicks[i].k] = Math.max(env[kicks[i].k], kicks[i].v); kicks.splice(i, 1); }
		      els.forEach((e, k) => {
		        env[k] *= Math.exp(-dt / 210);
		        const idle = playing ? 0.12 + 0.06 * Math.sin(now / 260 + k * 1.7) : 0;
		        const hgt = (3 + 9 * Math.min(1, Math.max(idle, env[k]))).toFixed(1);
		        if (e._h !== hgt) { e._h = hgt; e.style.height = `${hgt}px`; }
		      });
		    },
		  };
		}

		// Light that moves with the music (sample: tools/samples/glow.html).
		//   - New session (the composer centred, DSH's "hero"): a thin ring of light along the composer card's edge, brighter
		//     on each beat. No lyrics there.
		//   - The first message (the composer goes down to the bottom): the composer glides down instead of jumping, and the
		//     ring opens at the top centre: its two ends draw back down both sides and along the bottom edge to its middle,
		//     bringing the lyric in under the card as they round the bottom corners. Then the window's own edge lights from
		//     the bottom centre, a moment along the bottom, then quickly up both sides to meet at the top.
		//   - In a conversation, the window's edge glows with the beat, quietly. Back to a new session, it draws back the way
		//     it came and the ring grows up from the bottom centre round the card. From a page with no conversation (the
		//     settings, the plugin manager) straight to a new session, nothing travels: the ring fades in, the edge fades out. Paused, the light fades out slowly and
		//     comes back with the music; the music stopping (the player gone) draws it back. The window's edge can be turned
		//     off in the settings (edgeOn).
		// Colour: picked from the cover (a clear mid-tone of its most colourful part), DSH's blue without a cover.
		// env: { reduced, state() -> 'playing' | 'paused' | 'none', edgeOn() -> bool, cover() -> url | null, carried }

		// On Windows the minimise / maximise / close buttons are drawn by the system over the page's top right, on a fill of
		// their own. DSH takes that fill from a hidden probe reading the title strip's colour, and the page under the buttons is
		// that same strip. While the window's edge is lit, or the cover background shows (the strip turns translucent over it),
		// the probe reads clear: the buttons sit on the page itself, and neither the light nor the cover's colour stops at them.
		// Called whenever either changes (glow.js, music.js); it reads both from the page, so any instance can call it.
		function dshmuCaption() {
		  const html = document.documentElement;
		  let on = false;
		  if (html.hasAttribute('data-windows-titlebar')) {
		    on = html.hasAttribute('data-dshmu-bg');
		    if (!on) for (const e of document.querySelectorAll('.dshmu-edge, .dshmu-edge-css')) if (e.style.display !== 'none') { on = true; break; }
		  }
		  const s = document.getElementById('dshmu-caption');
		  if (on === !!s) return;
		  if (!on) { s.remove(); return; }
		  const style = document.createElement('style');
		  style.id = 'dshmu-caption';
		  style.textContent = 'body > span[style*="--dsw-specific-sidebar-fill"] { background-color: transparent !important; }';
		  document.head.append(style);
		}

		function createGlow(env) {
		  const NS = 'http://www.w3.org/2000/svg';
		  const clamp01 = (x) => Math.max(0, Math.min(1, x));
		  const seg = (x, a, b) => clamp01((x - a) / (b - a));
		  const easeIO = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
		  const out3 = (x) => 1 - Math.pow(1 - x, 3);
		  const smooth = (x) => x * x * (3 - 2 * x);
		  const RETRACT_MS = 1050, GROW_MS = 1000;
		  let raf = 0, last = 0, kick_ = 0, pulse = 0, edgeOut = 0, disposed = false;
		  let ringGeo = null;         // the ring's path for the card's present box: { key, rr, w, h, r }
		  let content = null, phase = null, card = null, root = null, cardTop = null;
		  let flip = null;            // { seat, dy, t0, ms }
		  let leftNone = -Infinity;   // when the page last went from showing no conversation to showing one
		  let hold = null;            // the composer row whose lyric waits for the ring
		  const ring = { svg: null, line: null, k: 0, anim: null };   // k: shown (fades); anim: { kind: 'retract' | 'grow', t0, edgeAt }
		  const edge = { svg: null, line: null, css: null, s: 0, o: 0, anim: null, want: false, size: '' };
		  if (env.carried?.edge) { edge.s = 1; edge.o = 1; edge.want = true; edgeElements(); }
		  if (env.carried?.ring) ring.k = 1;

		  // ---------------------------------------------------------------- the colour
		  let colourOf = null;
		  function colour() {
		    const url = env.cover();
		    if (url === colourOf) return;
		    colourOf = url;
		    const html = document.body;   // where the theme colours are, so a colour named by token resolves
		    if (!url) { html.style.removeProperty('--dshmu-glow-c'); return; }
		    const img = new Image();
		    img.onload = () => {
		      if (colourOf !== url) return;
		      try {
		        const c = document.createElement('canvas'); c.width = c.height = 32;
		        const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 32, 32);
		        const px = x.getImageData(0, 0, 32, 32).data, list = [];
		        for (let i = 0; i < px.length; i += 4) {
		          const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
		          list.push({ r, g, b, w: (mx - mn) * (0.4 + mx) });
		        }
		        list.sort((p, q) => q.w - p.w);
		        const top = list.slice(0, 80);
		        let r = 0, g = 0, b = 0;
		        for (const p of top) { r += p.r; g += p.g; b += p.b; }
		        r /= top.length; g /= top.length; b /= top.length;
		        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
		        let hue = 0;
		        if (d) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
		        const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
		        html.style.setProperty('--dshmu-glow-c', s < 0.08
		          ? 'var(--dsw-alias-label-tertiary)'   // a grey cover: a quiet grey light
		          : `hsl(${Math.round(hue * 60 + 360) % 360} ${Math.round(Math.max(0.6, s) * 100)}% 56%)`);
		      } catch { html.style.removeProperty('--dshmu-glow-c'); }
		    };
		    img.src = url;
		  }

		  // ---------------------------------------------------------------- geometry
		  // A rounded rectangle as one closed path from the middle of its top (or bottom) edge, clockwise, its length L and
		  // the length q of one corner. The corners follow the CSS corner-shape the box draws with: DSH rounds its surfaces
		  // as superellipse(1.5) (squarer than a circle), so a circular arc would cut inside the composer's corners. k is the
		  // superellipse's K (1 = a circular arc, 2 = a squircle); its corner is |x|^n + |y|^n = r^n with n = 2^k.
		  function roundRect(x, y, w, h, r, from, k = 1) {
		    r = Math.max(0, Math.min(r, w / 2, h / 2));
		    if (Math.abs(k - 1) < 0.01) {
		      const L = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
		      const a = (x2, y2) => `A${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
		      const d = from === 'top'
		        ? `M${x + w / 2} ${y}H${x + w - r}${a(x + w, y + r)}V${y + h - r}${a(x + w - r, y + h)}H${x + r}${a(x, y + h - r)}V${y + r}${a(x + r, y)}Z`
		        : `M${x + w / 2} ${y + h}H${x + r}${a(x, y + h - r)}V${y + r}${a(x + r, y)}H${x + w - r}${a(x + w, y + r)}V${y + h - r}${a(x + w - r, y + h)}Z`;
		      return { d, L, q: (Math.PI * r) / 2 };
		    }
		    // the corner sampled finely enough to read as a curve; c = its centre, (sx, sy) which way it bulges, `fromV`:
		    // it starts on the vertical side (t from 0 to pi/2), else on the horizontal one (t from pi/2 to 0)
		    const e = 2 / Math.pow(2, k), N = 18;
		    let q = 0;
		    const corner = (cx, cy, sx, sy, fromV) => {
		      let out = '', px = 0, py = 0;
		      for (let i = 0; i <= N; i++) {
		        const t = ((fromV ? i : N - i) / N) * (Math.PI / 2);
		        const X = cx + sx * r * Math.pow(Math.cos(t), e), Y = cy + sy * r * Math.pow(Math.sin(t), e);
		        if (i) { out += `L${X.toFixed(2)} ${Y.toFixed(2)}`; q += Math.hypot(X - px, Y - py) / 4; }
		        px = X; py = Y;
		      }
		      return out;
		    };
		    const tr = corner(x + w - r, y + r, 1, -1, false), br = corner(x + w - r, y + h - r, 1, 1, true);
		    const bl = corner(x + r, y + h - r, -1, 1, false), tl = corner(x + r, y + r, -1, -1, true);
		    const L = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 4 * q;
		    const d = from === 'top'
		      ? `M${x + w / 2} ${y}H${x + w - r}${tr}V${y + h - r}${br}H${x + r}${bl}V${y + r}${tl}Z`
		      : `M${x + w / 2} ${y + h}H${x + r}${bl}V${y + r}${tl}H${x + w - r}${tr}V${y + h - r}${br}Z`;
		    return { d, L, q };
		  }
		  // The K of a box's top-left corner-shape (superellipse(K), round = 1, squircle = 2); 1 for anything else.
		  function cornerK(el) {
		    const v = getComputedStyle(el).getPropertyValue('corner-top-left-shape').trim();
		    if (!v || v === 'round') return 1;
		    if (v === 'squircle') return 2;
		    const m = /^superellipse\(\s*([\d.]+)\s*\)$/.exec(v);
		    return m ? Math.max(0.5, Math.min(4, Number(m[1]))) : 1;
		  }
		  // Show only the part of a closed path within s of position c, both ways round.
		  function lit(el, L, c, s) {
		    if (s <= 0.01) { el.style.visibility = 'hidden'; return; }
		    el.style.visibility = '';
		    if (s >= L / 2) { el.style.strokeDasharray = ''; el.style.strokeDashoffset = ''; return; }
		    el.style.strokeDasharray = `${(2 * s).toFixed(2)} ${(L - 2 * s).toFixed(2)}`;
		    el.style.strokeDashoffset = String(-((((c - s) % L) + L) % L).toFixed(2));
		  }

		  // ---------------------------------------------------------------- the page: the main conversation and its composer
		  function findContent() {
		    if (content?.isConnected) return content;
		    content = [...document.querySelectorAll('[data-conversation-content]')].find((e) => !e.closest('[data-sidebar-chat]')) ?? null;
		    return content;
		  }
		  function attachRing(cd) {
		    card = cd;
		    root?.removeAttribute('data-dshmu-ring-root');
		    root = cd?.parentElement ?? null;
		    if (!root) { ring.svg?.remove(); return; }
		    if (!ring.svg) {
		      ring.svg = document.createElementNS(NS, 'svg');
		      ring.svg.setAttribute('class', 'dshmu-ring');
		      ring.svg.setAttribute('aria-hidden', 'true');
		      ring.line = document.createElementNS(NS, 'path');
		      ring.svg.append(ring.line);
		    }
		    root.setAttribute('data-dshmu-ring-root', '');
		    root.append(ring.svg);
		  }
		  function setHold(dock) {
		    if (hold === dock) return;
		    hold?.removeAttribute('data-dshmu-hold');
		    hold = dock;
		    hold?.setAttribute('data-dshmu-hold', '');
		  }

		  // DSH swaps the composer between the centre and the bottom without motion; the music playing, it glides instead.
		  function glide(ms) {
		    const seat = card?.closest('[data-composer-seat]');
		    if (!seat || cardTop === null) return;
		    flip?.seat.style.removeProperty('transform');
		    const dy = cardTop - card.getBoundingClientRect().top;
		    if (Math.abs(dy) < 4) { flip = null; return; }
		    flip = { seat, dy, t0: performance.now(), ms };
		    seat.style.transform = `translateY(${dy.toFixed(1)}px)`;
		  }
		  function phaseChanged(from, to, playing) {
		    if (!playing) return;
		    if (from === 'hero' && to !== 'hero' && ring.k > 0.05) {
		      ring.anim = { kind: 'retract', t0: performance.now(), edgeAt: null };
		      setHold(root?.querySelector(':scope > [data-composer-dock]') ?? null);
		      glide(560);
		    } else if (to === 'hero' && from !== 'hero') {
		      if (performance.now() - leftNone < 600) return;   // from a page with no conversation: the ring fades in (frame)
		      ring.anim = { kind: 'grow', t0: performance.now() };
		      ring.k = 1;
		      glide(620);
		    }
		  }

		  // ---------------------------------------------------------------- the window's edge
		  function edgeTo(kind, ms) {
		    edge.anim = { kind, t0: performance.now(), s0: edge.s, o0: edge.o, ms };
		  }
		  function edgeElements() {
		    if (edge.svg) return;
		    // the instance before this one (the plugin reloading) leaves its lit edge up for this one to go on with
		    const ghost = globalThis.__dshmuEdge;
		    if (ghost) {
		      delete globalThis.__dshmuEdge;
		      clearTimeout(ghost.timer);
		      if (ghost.svg.isConnected) { edge.svg = ghost.svg; edge.line = ghost.svg.firstChild; edge.css = ghost.css; edge.css.style.transition = ''; return; }
		    }
		    edge.svg = document.createElementNS(NS, 'svg');
		    edge.svg.setAttribute('class', 'dshmu-edge');
		    edge.svg.setAttribute('aria-hidden', 'true');
		    edge.line = document.createElementNS(NS, 'path');
		    edge.svg.append(edge.line);
		    edge.css = document.createElement('div');
		    edge.css.className = 'dshmu-edge-css';
		    edge.css.setAttribute('aria-hidden', 'true');
		    document.body.append(edge.svg, edge.css);
		  }
		  function hideEdge() {
		    edgeOut = 0;
		    if (edge.svg && (edge.svg.style.display !== 'none' || edge.css.style.display !== 'none')) { edge.svg.style.display = 'none'; edge.css.style.display = 'none'; }
		    dshmuCaption();
		  }
		  function paintEdge(now, level) {
		    if (edge.o <= 0.001 && !edge.anim) { hideEdge(); return; }
		    edgeElements();
		    const W = innerWidth, H = innerHeight, rr = roundRect(0.75, 0.75, W - 1.5, H - 1.5, 8, 'bottom');
		    if (edge.anim) {
		      const t = now - edge.anim.t0, a = edge.anim;
		      if (a.kind === 'in') {
		        const bottom = (W / 2) / (rr.L / 2);
		        // from nothing: a moment along the bottom, then quickly up both sides; part-way (it was drawing back): on from there
		        edge.s = a.s0 < 0.02
		          ? (t < 300 ? bottom * out3(t / 300) : bottom + (1 - bottom) * easeIO(seg(t, 340, 1000)))
		          : a.s0 + (1 - a.s0) * easeIO(seg(t, 0, 600));
		        edge.o = a.o0 + (1 - a.o0) * smooth(seg(t, 0, 220));
		        if (t >= (a.s0 < 0.02 ? 1000 : 600)) { edge.s = 1; edge.o = 1; edge.anim = null; }
		      } else if (a.kind === 'out') {
		        edge.s = a.s0 * (1 - easeIO(seg(t, 0, 700)));
		        edge.o = a.o0 * (1 - smooth(seg(t, 450, 700)));
		        if (t >= 700) { edge.s = 0; edge.o = 0; edge.anim = null; }
		      } else if (a.kind === 'fadeIn') {
		        edge.s = 1; edge.o = a.o0 + (1 - a.o0) * smooth(seg(t, 0, 600));
		        if (t >= 600) { edge.o = 1; edge.anim = null; }
		      } else {
		        const ms = a.ms ?? 1200;
		        edge.o = a.o0 * (1 - smooth(seg(t, 0, ms)));
		        if (t >= ms) { edge.o = 0; edge.anim = null; }
		      }
		    }
		    if (edge.o <= 0.001 && !edge.anim) { hideEdge(); return; }   // gone out this frame: the loop may sleep after it
		    const o = (edge.o * (0.28 + 0.42 * level)).toFixed(3);
		    edgeOut = edge.o > 0.001 ? Number(o) : 0;
		    // all the way round, the edge is a plain layer whose opacity alone changes (cheap to draw every frame); on the way
		    // round, the path
		    if (edge.s >= 1) {
		      edge.svg.style.display = 'none';
		      edge.css.style.display = ''; edge.css.style.opacity = o;
		    } else {
		      edge.css.style.display = 'none';
		      edge.svg.style.display = '';
		      const size = `${W}x${H}`;
		      if (edge.size !== size) { edge.size = size; edge.line.setAttribute('d', rr.d); }
		      lit(edge.line, rr.L, 0, edge.s * rr.L / 2);
		      edge.line.style.opacity = o;
		    }
		    dshmuCaption();
		  }

		  // ---------------------------------------------------------------- one frame
		  function frame(now) {
		    raf = 0;
		    const dt = Math.min(50, last ? now - last : 16); last = now;
		    const st = env.state(), reduced = env.reduced.matches, playing = st === 'playing' && !reduced;
		    kick_ *= Math.exp(-dt / 300);
		    pulse += (kick_ - pulse) * Math.min(1, dt / 45);
		    const level = clamp01(pulse);

		    // where the composer is, and whether DSH just moved it
		    const c = findContent();
		    const ph = c?.getAttribute('data-content-phase') ?? 'none';
		    const cd = c?.querySelector('[data-composer-card]') ?? null;
		    if (cd !== card || (cd && root !== cd.parentElement)) attachRing(cd);
		    if (ph !== phase) {
		      const was = phase; phase = ph;
		      // no conversation on the page (the ring is gone with its card): back to one, the ring starts from nothing
		      if (ph === 'none') { ring.k = 0; ring.anim = null; } else if (was === 'none') leftNone = now;
		      if (was !== null && card) phaseChanged(was, ph, playing);
		    }

		    // the composer gliding to where DSH put it
		    if (flip) {
		      const k = out3(seg(now - flip.t0, 0, flip.ms));
		      if (k >= 1 || !flip.seat.isConnected) { flip.seat.style.removeProperty('transform'); flip = null; }
		      else flip.seat.style.transform = `translateY(${(flip.dy * (1 - k)).toFixed(1)}px)`;
		    }
		    if (card) cardTop = card.getBoundingClientRect().top - (flip ? flip.dy * (1 - out3(seg(now - flip.t0, 0, flip.ms))) : 0);

		    // the ring
		    if (card && ring.svg && !ring.anim) {
		      // fade in with the music (0.6 s), out slowly when it pauses (1.2 s)
		      const want = playing && phase === 'hero';
		      ring.k = want ? Math.min(1, ring.k + dt / 600) : Math.max(0, ring.k - dt / 1200);
		    }
		    const ringShown = !!(card && ring.svg && (ring.k > 0.001 || ring.anim));
		    if (ring.svg && ring.svg.style.display !== (ringShown ? '' : 'none')) ring.svg.style.display = ringShown ? '' : 'none';
		    if (ringShown) {
		      const x = card.offsetLeft + 0.5, y = card.offsetTop + 0.5, w = card.offsetWidth - 1, h = card.offsetHeight - 1;
		      const key = `${x},${y},${w},${h}`;
		      if (ringGeo?.key !== key || ringGeo.card !== card) {
		        const r = Math.max(0, (parseFloat(getComputedStyle(card).borderTopLeftRadius) || 28) - 0.5);
		        ringGeo = { key, card, w, h, r, rr: roundRect(x, y, w, h, r, 'top', cornerK(card)) };
		        ring.line.setAttribute('d', ringGeo.rr.d);
		      }
		      const { rr, r } = ringGeo, half = rr.L / 2;
		      let gap = 0;
		      if (ring.anim?.kind === 'retract') {
		        const t = now - ring.anim.t0;
		        gap = easeIO(seg(t, 0, RETRACT_MS)) * half;
		        // the two ends round the bottom corners: the lyric comes in, and the window's edge starts to light
		        const toBottom = w / 2 - r + 2 * rr.q + (h - 2 * r);
		        if (gap >= toBottom - 40) setHold(null);
		        if (ring.anim.edgeAt === null && gap >= toBottom - rr.q) ring.anim.edgeAt = now;
		        if (t >= RETRACT_MS) { ring.anim = null; ring.k = 0; setHold(null); }
		      } else if (ring.anim?.kind === 'grow') {
		        const t = now - ring.anim.t0;
		        gap = (1 - easeIO(seg(t, 0, GROW_MS))) * half;
		        if (t >= GROW_MS || phase !== 'hero') ring.anim = null;
		      }
		      lit(ring.line, rr.L, half, half - gap);
		      ring.line.style.opacity = (smooth(ring.k) * (0.42 + 0.58 * level) * (ring.anim?.kind === 'retract' ? 1 - smooth(seg(now - ring.anim.t0, RETRACT_MS - 200, RETRACT_MS)) : 1)).toFixed(3);
		    }

		    // the window's edge
		    const want = env.edgeOn() && playing && phase !== 'hero' && !(ring.anim?.kind === 'retract' && ring.anim.edgeAt === null);
		    if (want !== edge.want) {
		      edge.want = want;
		      if (want) edgeTo(edge.s >= 1 && edge.anim?.kind !== 'out' ? 'fadeIn' : 'in');
		      else if (phase === 'hero' && now - leftNone < 600) edgeTo('fadeOut', 600);   // from a page with no conversation
		      else edgeTo(st === 'paused' && phase !== 'hero' && env.edgeOn() && edge.s >= 1 ? 'fadeOut' : 'out');
		    }
		    paintEdge(now, reduced ? 0 : level);

		    const busy = playing || flip || ring.anim || ring.k > 0 || edge.anim || hold;
		    if (busy) raf = requestAnimationFrame(frame);
		    else { last = 0; phase = null; cardTop = null; }   // asleep: the next time starts from the page as it is then
		  }
		  function kick() { if (!raf && !disposed) raf = requestAnimationFrame(frame); }

		  return {
		    update() { if (disposed) return; colour(); kick(); },
		    beat(s) { kick_ = Math.max(kick_, s); kick(); },
		    // for the settings page's preview: the beat's glow (0..1), the window edge's opacity now, a composer card's ring
		    level: () => clamp01(pulse),
		    edgeOpacity: () => edgeOut,
		    ringPath(cd) {
		      const r = Math.max(0, (parseFloat(getComputedStyle(cd).borderTopLeftRadius) || 28) - 0.5);
		      return roundRect(cd.offsetLeft + 0.5, cd.offsetTop + 0.5, cd.offsetWidth - 1, cd.offsetHeight - 1, r, 'top', cornerK(cd)).d;
		    },
		    save: () => ({ edge: edge.want && edge.s >= 1 && edge.o > 0.5, ring: ring.k > 0.5 && !ring.anim }),
		    dispose() {
		      disposed = true;
		      cancelAnimationFrame(raf); raf = 0;
		      flip?.seat.style.removeProperty('transform');
		      setHold(null);
		      root?.removeAttribute('data-dshmu-ring-root');
		      ring.svg?.remove();
		      const clear = () => { edge.svg?.remove(); edge.css?.remove(); dshmuCaption(); document.body.style.removeProperty('--dshmu-glow-c'); };
		      if (!(edge.css && edge.want && edge.s >= 1 && edge.o > 0.5)) { clear(); return; }
		      // lit all the way round: left up for the next instance (the plugin reloading); faded out if none comes
		      const ghost = { svg: edge.svg, css: edge.css };
		      ghost.timer = setTimeout(() => {
		        if (globalThis.__dshmuEdge === ghost) delete globalThis.__dshmuEdge;
		        edge.css.style.transition = 'opacity .6s ease'; edge.css.style.opacity = '0';
		        setTimeout(clear, 700);
		      }, 2500);
		      globalThis.__dshmuEdge = ghost;
		    },
		  };
		}

		// dsh-music browser half. Shows the song and reports what the AI and you are doing, so the host can move the music:
		//   - the chat's running indicator: "Deep diving …" becomes the line being sung, lighting up word by word;
		//   - the statistics row under the composer (slot 'conversation.composer.dock'): the current line with a small cover
		//     while a song with lyrics plays, DSH's own readings (turns, tok/s, cache hit) and a Music Coding switch on hover,
		//     and a play button while nothing plays;
		//   - behind the whole window: the cover as slowly flowing colour (backdrop.js), the sidebar turning translucent;
		//   - the plugin's own page in the plugin manager (slot 'plugins.bundle.config'): its settings.
		// Signals sent to the host: AI working / done (running indicator), waiting for approval (approval card), and in
		// Music Coding how hard you are typing and when dictated text lands in the composer.
		// Everything here is reversible: remove the plugin and every place is as it was.
		const React = require('react');
		const { Switch, SegmentedControl, Input } = require('@deepseek-ai/dsh-client-ui-primitives');
		const h = React.createElement;

		// The indicator lyric is drawn the way DSH draws its own label: the TextShimmer structure (dsh-client-ui-primitives,
		// MIT) with a copy of the text in the moving highlight. Words change between two solid colours so glyphs stay crisp.
		// The composer row entries copy the statistics pill metrics (ui-chat StatsPills.module.css).
		//
		// A composer row entry's own box (a flex item of the row): DSH 0.3 wraps each entry in a display:contents
		// [data-slot-item] inside the slot's display:contents [data-slot]; DSH 0.2 had the slot's wrapper only. ours() is our
		// strip (rest: what follows it in the selector), theirs() DSH's readings: every other entry, never a wrapper (a
		// wrapper's visibility would carry into what it wraps, our strip too).
		const ours = (dock, rest = '') => `${dock} > [data-slot] > .dshmu-strip${rest}, ${dock} > [data-slot] > [data-slot-item] > .dshmu-strip${rest}`;
		const theirs = (dock) => `${dock} > [data-slot] > :not(.dshmu-strip, [data-slot-item]), ${dock} > [data-slot] > [data-slot-item] > :not(.dshmu-strip)`;
		const CSS = `
		/* The indicator lyric lies over DSH's label ("Deep diving …"), where the label starts; the two cross-fade. */
		[data-chat-running] [class*="runningText"], [data-dshmu-pv-running] [class*="runningText"] { transition: opacity .16s ease .06s; }
		:is([data-chat-running], [data-dshmu-pv-running]).dshmu-on [class*="runningText"] { opacity: 0; transition: opacity .12s ease; }
		.dshmu-ts { display: inline-grid; position: absolute; left: var(--dshmu-ts-x, 0px); top: var(--dshmu-ts-y, 0px); width: max-content;
		  max-width: min(60vw, 640px); min-width: 0; color: inherit; opacity: 0; visibility: hidden; transition: opacity .12s ease, visibility 0s .12s;
		  --dshmu-sung: var(--dsw-alias-label-deep-diving); --dshmu-dim: color-mix(in srgb, var(--dsw-alias-label-deep-diving) 38%, var(--dsw-alias-bg-base)); }
		:is([data-chat-running], [data-dshmu-pv-running]).dshmu-on .dshmu-ts { opacity: 1; visibility: visible; transition: opacity .16s ease .06s, visibility 0s; }
		/* Shown again as it was (DSH rebuilt the indicator or the composer row while the music went on): no fades. */
		[data-dshmu-still] [class*="runningText"], [data-dshmu-still] .dshmu-ts, [data-dshmu-still] .dshmu-ts *,
		[data-composer-dock][data-dshmu-still] > *, ${theirs('[data-composer-dock][data-dshmu-still]')}, ${ours('[data-composer-dock][data-dshmu-still]')},
		[data-dshmu-still] .dshmu-strip * { transition: none !important; }
		[data-dshmu-still] .dshmu-enter, [data-dshmu-still] .dshmu-in, [data-dshmu-still] .dshmu-from-r, [data-dshmu-still] .dshmu-from-l { animation: none !important; }
		.dshmu-c { display: block; min-width: 0; white-space: pre; overflow: hidden; text-overflow: ellipsis; }
		.dshmu-d { position: absolute; inset: 0; overflow: clip; pointer-events: none; user-select: none; }
		.dshmu-s { position: absolute; inset: 0; overflow: hidden; color: var(--dsw-alias-label-shimmer); mask-image: linear-gradient(105deg, transparent 0%, black 40% 60%, transparent 100%);
		  transform: translateX(-100%); animation-name: dshmu-sweep; }
		.dshmu-s * { color: inherit !important; }
		.dshmu-h { width: 100%; height: 100%; transform: translateX(100%); animation-name: dshmu-highlight; }
		.dshmu-s, .dshmu-h { animation-duration: 1.5s; animation-delay: .3s; animation-timing-function: steps(48, end); animation-iteration-count: infinite; }
		@keyframes dshmu-sweep { 0% { transform: translateX(-100%); } 66.6667%, 100% { transform: translateX(100%); } }
		@keyframes dshmu-highlight { 0% { transform: translateX(100%); } 66.6667%, 100% { transform: translateX(-100%); } }
		.dshmu-enter { animation: dshmu-enter 220ms cubic-bezier(.2, .8, .2, 1); }
		@keyframes dshmu-enter { from { opacity: 0; transform: translateY(4px); } }

		.dshmu-strip { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%;
		  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
		  color: var(--dsw-alias-label-tertiary); white-space: nowrap; --dshmu-sung: var(--dsw-alias-label-secondary); --dshmu-dim: var(--dsw-alias-label-tertiary); }
		.dshmu-strip > * { display: none; }
		.dshmu-strip[data-mode] > * { display: inline-flex; }
		.dshmu-pill { align-items: center; gap: 6px; box-sizing: border-box; min-width: 0; max-width: 100%; padding: 1px 8px; border: 0; border-radius: var(--dsw-radius-sm, 8px);
		  background: transparent; color: inherit; font: inherit; line-height: inherit; white-space: nowrap; }
		button.dshmu-pill { cursor: pointer; }
		@media (hover: hover) { button.dshmu-pill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); } }
		.dshmu-pill svg { width: 12px; height: 12px; flex: none; }
		/* The row's controls: the cover capsule (the song's artwork, beat bars after it while it plays) with the play / pause
		   button lying on the artwork, which dims under it: one round thing, playing or paused. A click on the capsule plays or
		   pauses too. With no player reporting at all, the play button alone starts the one used last. */
		.dshmu-ctrl { align-items: center; }
		.dshmu-ib { display: inline-grid; place-items: center; flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 999px;
		  background: transparent; color: inherit; font: inherit; cursor: pointer; }
		@media (hover: hover) { .dshmu-ib:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); } }
		.dshmu-ib:disabled { opacity: .4; cursor: default; }
		.dshmu-ib svg { width: 12px; height: 12px; }
		.dshmu-ctrl > .dshmu-pp { position: relative; z-index: 1; margin-right: 4px;
		  transition: margin-right .3s cubic-bezier(.2, .8, .2, 1), color .2s ease, background-color .12s; }
		.dshmu-pp svg { transition: transform .3s cubic-bezier(.2, .8, .2, 1); }
		.dshmu-cap { display: inline-flex; align-items: center; height: 22px; padding: 0 3px; border: 0; border-radius: 999px; background: var(--dsw-alias-interactive-bg-hover);
		  color: inherit; font: inherit; cursor: pointer; transition: background-color .12s; }
		@media (hover: hover) { .dshmu-cap:hover { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-active)); color: var(--dsw-alias-label-secondary); } }
		.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]) { visibility: hidden; }
		/* Scrolling on the capsule skips songs (down: next, up: previous). Hovered, two faint chevrons just outside its ends
		   say so: drawn thin and dim, not as buttons, and they take no clicks. The one the wheel went toward flicks outward. */
		.dshmu-cap { position: relative; }
		.dshmu-cap-hint { position: absolute; top: 50%; width: 3px; height: 6px; margin-top: -3px; pointer-events: none; color: var(--dsw-alias-label-tertiary);
		  opacity: 0; transition: opacity .3s ease, transform .3s cubic-bezier(.2, .8, .2, 1); }
		.dshmu-cap-hint svg { display: block; width: 100%; height: 100%; overflow: visible; }
		.dshmu-cap-hint[data-d="-1"] { left: -5px; transform: translateX(1.5px); }
		.dshmu-cap-hint[data-d="1"] { right: -6px; transform: translateX(-1.5px); }
		@media (hover: hover) { .dshmu-ctrl:hover .dshmu-cap-hint { opacity: .4; transform: none; } }
		.dshmu-cap .dshmu-cap-hint[data-flick] { opacity: .85; transition: opacity .08s ease, transform .08s ease; }
		.dshmu-cap .dshmu-cap-hint[data-flick][data-d="-1"] { transform: translateX(-1.5px); }
		.dshmu-cap .dshmu-cap-hint[data-flick][data-d="1"] { transform: translateX(1.5px); }
		.dshmu-cap-art { position: relative; display: grid; place-items: center; width: 16px; height: 16px; flex: none; border-radius: 4px; overflow: hidden;
		  background: var(--dsw-alias-interactive-bg-hover); transition: filter .2s ease; }
		.dshmu-cap-art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
		.dshmu-cap-art svg { width: 11px; height: 11px; transition: opacity .2s; }
		.dshmu-cap-art:not([data-blank]) svg { display: none; }
		.dshmu-eq { display: inline-flex; align-items: center; gap: 2px; height: 12px; }
		.dshmu-eq i { flex: none; width: 2px; height: 3px; border-radius: 1px; background: currentColor; }
		.dshmu-cap .dshmu-eq { max-width: 0; margin: 0; opacity: 0; overflow: hidden;
		  transition: max-width .26s cubic-bezier(.2, .8, .2, 1), margin .26s cubic-bezier(.2, .8, .2, 1), opacity .16s ease; }
		.dshmu-strip[data-play="playing"] .dshmu-cap .dshmu-eq { max-width: 20px; margin: 0 5px 0 6px; opacity: 1; }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-pp { margin-right: -22px; color: #fff; }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-pp svg { transform: scale(.72); }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-pp:hover { background: transparent; }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-cap-art { filter: brightness(.62); }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-ctrl:has(> .dshmu-pp:hover) .dshmu-cap-art { filter: brightness(.45); }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-ctrl:has(.dshmu-cap-art[data-blank]) > .dshmu-pp { color: inherit; }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-cap-art[data-blank] { filter: none; }
		.dshmu-strip:not([data-play="none"]):not(:has(.dshmu-cap:is([aria-expanded="true"], [data-dshmu-landing]))) .dshmu-cap-art[data-blank] svg { opacity: 0; }
		.dshmu-strip[data-play="none"] .dshmu-cap { display: none; }
		.dshmu-strip[data-play="none"] .dshmu-pp { margin-right: 0; }
		/* a new song's first words come in from the side the song went */
		.dshmu-from-r { animation: dshmu-from-r .3s cubic-bezier(.2, .8, .2, 1); }
		.dshmu-from-l { animation: dshmu-from-l .3s cubic-bezier(.2, .8, .2, 1); }
		@keyframes dshmu-from-r { from { opacity: 0; transform: translateX(14px); } }
		@keyframes dshmu-from-l { from { opacity: 0; transform: translateX(-14px); } }
		.dshmu-cover { width: 14px; height: 14px; flex: none; border-radius: 3px; object-fit: cover; }
		.dshmu-line { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
		.dshmu-in { animation: dshmu-fade 220ms ease-out; }
		.dshmu-sep { margin: 0 6px; }
		/* The row. DSH's readings and our play button stay where they are; the lyric lies over the middle of the row (top:
		   below the row's 4px top padding, InputBar.module.css .dock). The two take turns, cross-fading (the one going first,
		   the one coming a moment later), so neither moves the other: the lyric while a song with lyrics plays and the row is
		   left alone; the readings while it is hovered, focused or one of its panels is open, and whenever no lyric plays.
		   The row spans the composer while the lyric is up, so hovering anywhere along it brings the readings. Slot entries
		   sit inside display:contents wrappers (see ours() / theirs()); the context meter is a direct child. Our entry goes
		   after DSH's readings and before the meter. */
		[data-composer-dock]:has(.dshmu-strip) { position: relative; }
		${ours('[data-composer-dock]')} { order: 1; }
		[data-composer-dock]:has(.dshmu-strip) > :not([data-slot]) { order: 2; }
		[data-composer-dock]:has(.dshmu-strip[data-mode="lyric"]) { align-self: stretch; }
		.dshmu-strip > .dshmu-lyric { position: absolute; left: 50%; top: 4px; bottom: 0; translate: -50% 0; max-width: 100%; }
		[data-composer-dock]:has(.dshmu-strip) > :not([data-slot]), ${theirs('[data-composer-dock]:has(.dshmu-strip)')},
		.dshmu-strip > .dshmu-ctrl { transition: opacity .16s ease .06s, visibility 0s; }
		.dshmu-strip > .dshmu-lyric { opacity: 0; visibility: hidden; transition: opacity .12s ease, visibility 0s .12s, width .28s cubic-bezier(.2, .8, .2, 1); }
		${ours('[data-composer-dock]:not(:hover, :focus-within, :has([aria-expanded="true"]))', '[data-mode="lyric"] > .dshmu-lyric')} {
		  opacity: 1; visibility: visible; transition: opacity .16s ease .06s, visibility 0s, width .28s cubic-bezier(.2, .8, .2, 1); }
		/* While the lyric glides to the width of its new line (glideWidth), the text is cut off plainly rather than with "…" */
		.dshmu-lyric[data-dshmu-glide] .dshmu-line { text-overflow: clip; }
		[data-composer-dock]:has(.dshmu-strip[data-mode="lyric"]):not(:hover, :focus-within, :has([aria-expanded="true"])) > :not([data-slot]),
		${theirs('[data-composer-dock]:has(.dshmu-strip[data-mode="lyric"]):not(:hover, :focus-within, :has([aria-expanded="true"]))')},
		${ours('[data-composer-dock]:not(:hover, :focus-within, :has([aria-expanded="true"]))', '[data-mode="lyric"] > .dshmu-ctrl')} {
		  opacity: 0; visibility: hidden; transition: opacity .12s ease, visibility 0s .12s; }
		/* The context line (ctxline.js) on the composer card's bottom edge; DSH's ring hides while ours is drawn */
		[data-dshmu-ctx-root] { position: relative; }
		[data-dshmu-ctx] > :not([data-slot]) button[aria-haspopup="dialog"] svg { visibility: hidden; }
		.dshmu-ctx { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none;
		  --dshmu-glow: var(--dsw-alias-brand-primary-new-colorprimary-new-color, rgb(86, 134, 254)); }
		.dshmu-ctx path { fill: none; stroke-linecap: round; stroke-linejoin: round; }
		.dshmu-ctx-track { stroke: var(--dsw-alias-border-l3); stroke-width: 2; }
		.dshmu-ctx-bar { stroke: var(--dsw-alias-border-l3); stroke-width: 1.25; }
		.dshmu-ctx-gray { stroke: var(--dsw-alias-label-tertiary); stroke-width: 2; }
		.dshmu-ctx-glow { stroke-width: 2; filter: drop-shadow(0 0 2px var(--dshmu-glow)) drop-shadow(0 0 6px color-mix(in srgb, var(--dshmu-glow) 70%, transparent)); }
		.dshmu-ctx-stop { stop-color: var(--dshmu-glow); }
		@keyframes dshmu-fade { from { opacity: 0; } }

		/* Cover background behind the whole window. The layer sits under the app (fixed, z-index -1); while it shows, the
		   app's base ground goes transparent (the page's own ground below is the same colour, so that changes nothing) and the
		   sidebar turns into a translucent tint of its own colour, from 100% down to 55% as the layer comes in (--dshmu-tint,
		   set with the layer's opacity in one step, so the two move together). The originals are captured on body, where the
		   theme defines them, so the overrides follow light and dark. Cards, the composer and menus keep their own opaque
		   surfaces. */
		body { --dshmu-sidebar: var(--dsw-specific-sidebar-fill); --dshmu-base: var(--dsw-alias-bg-base); }
		html[data-dshmu-bg] body > :has([data-shell-bottom]) {
		  --dsw-alias-bg-base: transparent;
		  --dsw-specific-sidebar-fill: color-mix(in srgb, var(--dshmu-sidebar) var(--dshmu-tint, 55%), transparent);
		}
		.dshmu-bg { position: fixed; inset: 0; z-index: -1; pointer-events: none; opacity: 0; }
		.dshmu-bg canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
		.dshmu-bg .dshmu-veil { position: absolute; inset: 0; background: var(--dsw-alias-bg-base); opacity: calc(1 - var(--dshmu-bg-strength, .32)); transition: opacity .3s ease; }

		/* The player unfolded from the capsule (island.js): laid out in the window, over the page. The frame grows from the
		   capsule to the panel; the cover and the bars fly from the capsule to their places. --dshmu-isl-k: how far open. */
		.dshmu-isl { position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 40; color: var(--dsw-alias-label-secondary); font: 12px/1.5 var(--dsw-font-family);
		  --dshmu-isl-sung: var(--dsw-alias-label-primary); --dshmu-isl-dim: var(--dsw-alias-label-tertiary); }
		.dshmu-isl[hidden] { display: none; }
		.dshmu-isl-clip { position: fixed; overflow: hidden; backdrop-filter: blur(20px) saturate(1.2);
		  background: color-mix(in srgb, var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-1)) calc(var(--dshmu-isl-k, 0) * 100%), var(--dsw-alias-interactive-bg-hover));
		  box-shadow: 0 0 0 .5px color-mix(in srgb, var(--dsw-alias-border-l2) calc(var(--dshmu-isl-k, 0) * 100%), transparent), 0 calc(8px * var(--dshmu-isl-k, 0)) calc(28px * var(--dshmu-isl-k, 0)) rgb(0 0 0 / calc(.13 * var(--dshmu-isl-k, 0))); }
		.dshmu-isl-tint { position: absolute; inset: -40px; pointer-events: none; }
		.dshmu-isl-tint img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; filter: blur(34px) saturate(1.5); opacity: 0; transition: opacity .5s ease; }
		.dshmu-isl-tint img[data-on] { opacity: .26; }
		body[data-ds-dark-theme] .dshmu-isl-tint img[data-on] { opacity: .34; }
		.dshmu-isl-body { position: absolute; width: 300px; box-sizing: border-box; padding: 14px 14px 10px; }
		.dshmu-isl-head { display: flex; align-items: center; gap: 12px; height: 52px; }
		.dshmu-isl-slot { width: 52px; height: 52px; flex: none; }
		.dshmu-isl-meta { min-width: 0; flex: 1; display: grid; }
		.dshmu-isl-meta > div { grid-area: 1 / 1; min-width: 0; transition: transform .3s cubic-bezier(.2, .8, .2, 1), opacity .22s ease; }
		.dshmu-isl-t { font-size: 13px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.dshmu-isl-a { font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.dshmu-isl-eqslot { width: 17px; height: 14px; flex: none; align-self: flex-start; margin-top: 4px; }
		.dshmu-isl-ly { position: relative; height: 66px; margin-top: 12px; overflow: hidden; text-align: center; mask-image: linear-gradient(transparent, #000 32%, #000 68%, transparent); }
		.dshmu-isl-col { position: absolute; left: 0; right: 0; top: 0; transition: transform .42s cubic-bezier(.2, .8, .2, 1), opacity .25s ease; }
		.dshmu-isl-col > div { height: 22px; line-height: 22px; font-size: 13px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
		  transform: scale(.92); transition: transform .42s cubic-bezier(.2, .8, .2, 1), color .3s ease; }
		.dshmu-isl-col > div[data-cur] { transform: none; color: var(--dsw-alias-label-secondary); }
		.dshmu-isl-col[data-none] > div { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
		.dshmu-isl-seek { position: relative; display: flex; align-items: center; height: 14px; margin: 7px 0 -1px; touch-action: none; }
		.dshmu-isl-seek[data-can] { cursor: pointer; }
		.dshmu-isl-seek[hidden] { display: flex; visibility: hidden; }
		.dshmu-isl-bar { position: relative; flex: 1; height: 3px; border-radius: 3px; background: var(--dsw-alias-border-l3); overflow: hidden; transition: height .15s ease; }
		.dshmu-isl-seek[data-can]:hover .dshmu-isl-bar, .dshmu-isl-seek[data-drag] .dshmu-isl-bar { height: 5px; }
		.dshmu-isl-knob { position: absolute; top: 50%; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; background: var(--dsw-alias-label-primary);
		  box-shadow: 0 1px 3px rgb(0 0 0 / .2); opacity: 0; transform: scale(.4); transition: opacity .15s ease, transform .15s ease; pointer-events: none; }
		.dshmu-isl-seek[data-can]:hover .dshmu-isl-knob, .dshmu-isl-seek[data-drag] .dshmu-isl-knob { opacity: 1; transform: none; }
		.dshmu-isl-bar i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: var(--dsw-alias-label-secondary); }
		.dshmu-isl-times { display: flex; justify-content: space-between; height: 17px; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
		.dshmu-isl-times[hidden] { display: flex; visibility: hidden; }
		.dshmu-isl-btns { display: flex; align-items: center; justify-content: center; gap: 10px; margin-top: 6px; }
		.dshmu-isl-btns .dshmu-ib { width: 30px; height: 30px; border-radius: 8px; color: var(--dsw-alias-label-secondary); }
		.dshmu-isl-btns .dshmu-ib[hidden] { display: inline-grid; visibility: hidden; }
		.dshmu-isl-btns .dshmu-ib svg { width: 14px; height: 14px; }
		.dshmu-isl-btns .dshmu-isl-pp { width: 36px; height: 36px; border-radius: 999px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
		.dshmu-isl-btns .dshmu-isl-pp svg { width: 16px; height: 16px; transition: transform .25s cubic-bezier(.3, 1.6, .5, 1); }
		.dshmu-isl-btns .dshmu-isl-pp[data-pop] svg { transform: scale(.7); transition: none; }
		.dshmu-isl-btns .dshmu-isl-mode svg { width: 15px; height: 15px; transition: transform .35s cubic-bezier(.2, .8, .2, 1), opacity .2s; }
		.dshmu-isl-btns .dshmu-isl-mode[data-on="true"] { color: var(--dsw-alias-label-primary); }
		.dshmu-isl-btns .dshmu-isl-mode[data-turn] svg { transform: rotate(-90deg) scale(.6); opacity: 0; transition: none; }
		.dshmu-isl-gap { width: 30px; flex: none; }
		.dshmu-isl-say { position: absolute; left: 0; right: 0; bottom: 4px; text-align: center; font-size: 11px; color: var(--dsw-alias-label-tertiary); opacity: 0; transition: opacity .2s; pointer-events: none; }
		.dshmu-isl-say[data-show] { opacity: 1; }
		.dshmu-isl-cover { position: fixed; z-index: 1; overflow: hidden; display: grid; place-items: center; background: var(--dsw-alias-interactive-bg-hover);
		  box-shadow: 0 calc(2px * var(--dshmu-isl-k, 0)) calc(10px * var(--dshmu-isl-k, 0)) rgb(0 0 0 / calc(.14 * var(--dshmu-isl-k, 0))); }
		.dshmu-isl-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform .38s cubic-bezier(.2, .8, .2, 1), opacity .3s ease; }
		.dshmu-isl-note { display: none; width: 45%; height: 45%; color: var(--dsw-alias-label-tertiary); }
		.dshmu-isl-note svg { width: 100%; height: 100%; }
		.dshmu-isl-cover[data-blank] .dshmu-isl-note { display: block; }
		.dshmu-isl-eq { position: fixed; z-index: 1; transform-origin: 0 50%; color: var(--dsw-alias-label-secondary); transition: opacity .2s; }

		/* The light with the music (glow.js): a ring along the composer card in a new session, the window's edge in a
		   conversation. Colour: --dshmu-glow-c (from the cover, set on body), DSH's blue without one. The composer row's lyric
		   waits (data-dshmu-hold) while the ring draws back to bring it in. */
		.dshmu-ring, .dshmu-edge, .dshmu-edge-css { --dshmu-g: var(--dshmu-glow-c, var(--dsw-alias-brand-primary-new-colorprimary-new-color, rgb(86, 134, 254))); }
		[data-dshmu-ring-root] { position: relative; }
		.dshmu-ring { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 2; }
		.dshmu-ring path, .dshmu-edge path { fill: none; stroke: var(--dshmu-g); stroke-linecap: round; }
		.dshmu-ring path { stroke-width: 1.25; filter: drop-shadow(0 0 2px var(--dshmu-g)) drop-shadow(0 0 7px color-mix(in srgb, var(--dshmu-g) 60%, transparent)); }
		.dshmu-edge { position: fixed; left: 0; top: 0; width: 100vw; height: 100vh; overflow: visible; pointer-events: none; z-index: 2147483000; }
		.dshmu-edge path { stroke-width: 1.5; filter: drop-shadow(0 0 3px var(--dshmu-g)) drop-shadow(0 0 12px color-mix(in srgb, var(--dshmu-g) 55%, transparent)); }
		.dshmu-edge-css { position: fixed; inset: 0; border-radius: 8px; pointer-events: none; z-index: 2147483000; will-change: opacity;
		  box-shadow: inset 0 0 0 1.5px var(--dshmu-g), inset 0 0 4px 1px color-mix(in srgb, var(--dshmu-g) 80%, transparent),
		    inset 0 0 14px 2px color-mix(in srgb, var(--dshmu-g) 45%, transparent); }
		${ours('[data-composer-dock][data-dshmu-hold]', ' > .dshmu-lyric')} { opacity: 0 !important; visibility: hidden !important; transition: none !important; }

		/* The settings page's preview: a copy of the DSH window as it last showed a conversation (the page itself takes the
		   conversation's place), with this plugin's things live on it: the lyric row, the running indicator, the window's edge
		   and the cover background, all as the settings now make them. Only the composer row takes the pointer. */
		.dshmu-pv { position: relative; width: 100%; overflow: hidden; border-radius: 8px; isolation: isolate; background: var(--dshmu-base);
		  box-shadow: 0 0 0 .5px var(--dsw-alias-border-l2), 0 6px 24px rgb(0 0 0 / .08); }
		.dshmu-pv-bg { position: absolute; inset: 0; z-index: -1; pointer-events: none; }
		.dshmu-pv-bg canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
		.dshmu-pv-bg .dshmu-veil { position: absolute; inset: 0; background: var(--dshmu-base); opacity: calc(1 - var(--dshmu-bg-strength, .32)); }
		.dshmu-pv-scale { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
		.dshmu-pv-app { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; pointer-events: none; }
		.dshmu-pv-app [data-composer-dock], .dshmu-pv-app [data-composer-dock] * { pointer-events: auto; }
		html[data-dshmu-bg] .dshmu-pv-app { --dsw-alias-bg-base: transparent;
		  --dsw-specific-sidebar-fill: color-mix(in srgb, var(--dshmu-sidebar) var(--dshmu-tint, 55%), transparent); }
		.dshmu-pv-edge { position: absolute; inset: 0; border-radius: 8px; pointer-events: none; z-index: 2147483000; opacity: 0;
		  --dshmu-g: var(--dshmu-glow-c, var(--dsw-alias-brand-primary-new-colorprimary-new-color, rgb(86, 134, 254)));
		  box-shadow: inset 0 0 0 1.5px var(--dshmu-g), inset 0 0 4px 1px color-mix(in srgb, var(--dshmu-g) 80%, transparent),
		    inset 0 0 14px 2px color-mix(in srgb, var(--dshmu-g) 45%, transparent); }
		.dshmu-pv-ring { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 2;
		  --dshmu-g: var(--dshmu-glow-c, var(--dsw-alias-brand-primary-new-colorprimary-new-color, rgb(86, 134, 254))); }
		.dshmu-pv-ring path { fill: none; stroke: var(--dshmu-g); stroke-width: 1.25; filter: drop-shadow(0 0 2px var(--dshmu-g)) drop-shadow(0 0 7px color-mix(in srgb, var(--dshmu-g) 60%, transparent)); }
		.dshmu-pv-none { padding: 28px 16px; text-align: center; color: var(--dsw-alias-label-tertiary); font-size: 12px; border-radius: 8px; box-shadow: 0 0 0 .5px var(--dsw-alias-border-l2); }
		.dshmu-range { display: inline-flex; align-items: center; gap: 10px; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
		.dshmu-range input { width: 180px; accent-color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, rgb(86, 134, 254)); }
		.dshmu-range span { width: 36px; text-align: right; }

		/* On this plugin's own page in DSH's plugin manager, its README (the page's long description) and the one-line
		   description under its name are left out, so the settings and their preview come first. GitHub and npm still show
		   both. */
		:has(> section[data-plugin-config] .dshmu-set) > section[data-detail-document] { display: none !important; }
		:has(> * > section[data-plugin-config] .dshmu-set) > :has(> p > code[data-plugin-name]) > p:not(:has(> code[data-plugin-name])) { display: none !important; }

		/* The plugin's settings */
		.dshmu-set { display: flex; flex-direction: column; gap: 14px; }
		.dshmu-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
		.dshmu-row > span:first-child { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
		.dshmu-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
		/* lyric timing: pick the player, then its number (DSH's own selects: a native select drawn like its inputs) */
		.dshmu-offsets { display: flex; gap: 8px; align-items: center; }
		.dshmu-offsets input { width: 72px; }
		.dshmu-select { appearance: none; height: 32px; padding: 0 30px 0 10px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md);
		  background: var(--dsw-alias-bg-layer-1) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right 10px center / 12px 12px;
		  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; outline: none; cursor: pointer; }
		.dshmu-select:focus-visible { border-color: var(--dsw-alias-state-business-primary); }
		.dshmu-select option { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
		@media (prefers-reduced-motion: reduce) {
		  .dshmu-d { display: none; } .dshmu-enter, .dshmu-in, .dshmu-from-r, .dshmu-from-l { animation: none !important; }
		  .dshmu-ts, .dshmu-strip > *, .dshmu-strip .dshmu-ctrl *, .dshmu-isl *, .dshmu-veil, [data-chat-running] [class*="runningText"],
		  [data-composer-dock]:has(.dshmu-strip) > *, ${theirs('[data-composer-dock]:has(.dshmu-strip)')}, ${ours('[data-composer-dock]')} { transition: none !important; }
		}
		`;

		const LOCALE = {
		  zh: {
		    play: '播放音乐', resume: '播放', pause: '暂停', prev: '上一首', next: '下一首',
		    mode: '播放模式', mode_order: '顺序播放', mode_list: '列表循环', mode_one: '单曲循环', mode_shuffle: '随机播放',
		    noSeek: '这个播放器不允许从外部调进度', nowPlaying: '正在播放：{title}', pausedSong: '已暂停：{title}', searchingLyrics: '正在找歌词…', noLyrics: '这首歌没有歌词',
		    summaryBg: '背景 {bg}',
		    musicCoding: 'Music Coding 模式', musicCodingHint: 'AI 干完活音乐渐弱到静音，你打字、说话、发消息时再回来；新歌淡入；静音时跳过不合适的歌',
		    backdrop: '封面背景', backdropHint: '整个窗口底下流动的封面颜色',
		    lyricsOn: '显示歌词', lyricsOnHint: '关掉后输入栏下面只显示歌名和封面',
		    translation: '显示翻译', translationHint: '外文歌的歌词后面跟着中文翻译',
		    previewNone: '打开一个对话之后，这里会显示 DSH 窗口放歌时的样子', previewMessage: '帮我看看这个函数为什么报错', previewFolders: 'my-app|website|scripts|notes', previewSessions: '整理项目的目录结构|把配置改成从环境变量读|给登录页加记住密码|修一下分页的边界情况|写一份接口文档|优化首页加载速度',
		    edgeGlow: '窗口边缘光', edgeGlowHint: '对话时窗口四周的边缘跟着节拍轻轻发亮', off: '关', light: '淡', medium: '中', strong: '浓',
		    duck: '等你批准时的音量', duckHint: '只调整播放器自己；macOS 支持 Apple Music / Spotify', fadeIn: '新歌淡入（Music Coding）', beat: '跟鼓点', beatHint: '鲸尾和背景跟着重拍动', beatUnavailable: 'macOS 暂不支持系统音频环回采集',
		    offsets: '歌词快慢', offsetsHint: '先选播放器，再填它的歌词要提前多少毫秒（负数＝推后）', offsetsPlayer: '播放器',
		    player_cloudmusic: '网易云音乐', player_QQMusic: 'QQ 音乐', player_KuGou: '酷狗音乐', player_SodaMusic: '汽水音乐', player_kwmusic: '酷我音乐', player_bodian_pc: '波点音乐', 'player_Microsoft.Media.Player': '媒体播放器',
		    model: '判断歌曲情绪用的模型', modelHint: '只在 Music Coding 里、本地测不准时问，每首一次',
		    summary: 'Music Coding {mc} · 背景 {bg}', on: '开',
		  },
		  en: {
		    play: 'Play music', resume: 'Play', pause: 'Pause', prev: 'Previous', next: 'Next',
		    mode: 'Play mode', mode_order: 'In order', mode_list: 'Repeat all', mode_one: 'Repeat one', mode_shuffle: 'Shuffle',
		    noSeek: 'This player does not let others move its position', nowPlaying: 'Now playing: {title}', pausedSong: 'Paused: {title}', searchingLyrics: 'Looking for lyrics…', noLyrics: 'No lyrics for this song',
		    summaryBg: 'Background {bg}',
		    musicCoding: 'Music Coding mode', musicCodingHint: 'Music fades out when the AI is done and comes back as you type, speak or send; new songs fade in; unsuitable songs are skipped while silent',
		    backdrop: 'Cover background', backdropHint: 'The cover as flowing colour behind the whole window',
		    lyricsOn: 'Show lyrics', lyricsOnHint: 'Off: the row under the input shows only the song and its cover',
		    translation: 'Show translations', translationHint: 'A translation after each line, for songs in other languages',
		    previewNone: 'Open a conversation, and the DSH window with the music will show here', previewMessage: 'Why does this function throw?', previewFolders: 'my-app|website|scripts|notes', previewSessions: 'Tidy up the project layout|Read the config from env vars|Remember me on the login page|Fix the pagination edge case|Write the API docs|Speed up the home page',
		    edgeGlow: 'Window edge light', edgeGlowHint: 'In a conversation, the window\'s edge lights softly with the beat', off: 'Off', light: 'Light', medium: 'Medium', strong: 'Strong',
		    duck: 'Volume while waiting for approval', duckHint: 'Only the player itself; Apple Music / Spotify on macOS', fadeIn: 'New song fade-in (Music Coding)', beat: 'Follow the beat', beatHint: 'The whale tail and the background move with the kick', beatUnavailable: 'System-audio loopback capture is not available on macOS yet',
		    offsets: 'Lyric timing', offsetsHint: 'Pick a player, then how many ms earlier its lyrics show (negative = later)', offsetsPlayer: 'Player',
		    player_cloudmusic: 'NetEase Cloud Music', player_QQMusic: 'QQ Music', player_KuGou: 'KuGou', player_SodaMusic: 'Soda Music', player_kwmusic: 'Kuwo', player_bodian_pc: 'Bodian', 'player_Microsoft.Media.Player': 'Media Player',
		    model: 'Model for song moods', modelHint: 'Asked only in Music Coding, once per song, when measuring is not enough',
		    summary: 'Music Coding {mc} · background {bg}', on: 'on',
		  },
		};
		const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.9v10.2a.7.7 0 0 0 1.07.6l8.1-5.1a.7.7 0 0 0 0-1.2l-8.1-5.1a.7.7 0 0 0-1.07.6z" fill="currentColor"/></svg>';
		const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.6" y="2.8" width="3" height="10.4" rx="1" fill="currentColor"/><rect x="9.4" y="2.8" width="3" height="10.4" rx="1" fill="currentColor"/></svg>';
		// Music Coding is set aside for now (2026-11-16): no switch on the page, and the host keeps it off. The code stays;
		// set this and MUSIC_CODING in src/host/index.js to true to bring it back.
		const MUSIC_CODING = false;

		const el = (cls, parent, tag = 'span') => { const e = document.createElement(tag); e.className = cls; parent?.append(e); return e; };
		const wordsOf = (l) => l.w ?? [[l.t, l.d, l.text]];
		function wordSpans(l) {
		  return wordsOf(l).map(([t, d, s]) => { const w = el('dshmu-w'); w.textContent = s; w.dataset.t = t; w.dataset.d = Math.max(1, d); return w; });
		}
		// Sung words take the place's "sung" colour, the rest its "dim" one; steps of 5% keep style writes rare.
		function paint(words, pos) {
		  for (const w of words.children) {
		    const k = Math.round(Math.max(0, Math.min(1, (pos - w.dataset.t) / w.dataset.d)) * 20) * 5;
		    if (w.dataset.k === String(k)) continue;
		    w.dataset.k = k;
		    w.style.color = `color-mix(in srgb, var(--dshmu-sung) ${k}%, var(--dshmu-dim))`;
		  }
		}
		function restart(e, cls = 'dshmu-enter') { e.classList.remove(cls); void e.offsetWidth; e.classList.add(cls); }
		const CARRY_KEY = 'dsh-music:carry', CARRY_MS = 20000;   // state handed to the next instance (see createMusic)

		function createMusic(remote, t) {
		  let media, cover = null, lyrics = null, lyricsStatus = null, settings = {}, aiIdle = false, mood = null, raf = 0, busy = null;
		  let whaleOwnsLyrics = document.documentElement.hasAttribute('data-dshw-music-active');
		  function onWhaleOwnership() {
		    const next = document.documentElement.hasAttribute('data-dshw-music-active');
		    if (next === whaleOwnsLyrics) return;
		    whaleOwnsLyrics = next;
		    kick();
		  }
		  // The song's lyrics are on their way until this time: the row is up meanwhile, naming the song (a song starting, or
		  // changing: the host clears the lyrics before the next song's arrive), so it and the context line come in once, and
		  // do not fold back and out again on a song change. Given up after LYRICS_WAIT.
		  let expect = 0;
		  const LYRICS_WAIT = 8000;
		  // A player that drops out of the system's Now Playing list between tracks is not gone: wait this long first.
		  const MEDIA_GRACE = 1000;
		  let gone = 0, heard = false, song = null;
		  const lifetime = new AbortController();
		  const strips = new Set();
		  const beatListeners = new Set();
		  const settingsListeners = new Set();
		  const live = (m) => m?.status === 'Playing' || m?.status === 'Changing';
		  // A click (play / pause, a place on the progress bar) answers at once. Until the player shows it took it, or HOLD
		  // passes, reports still describing it as it was do not undo it: the host repeats its last look when it passes the
		  // command on, and the player takes a moment to change. Without this the button flips back, then on again.
		  const HOLD = 2500;
		  let want = null, raw = null, wantTimer = 0;   // want: { song, status, pos, at, until, status?/pos? to check }
		  const songOf = (m) => m && `${m.app}\u0000${m.title}\u0000${m.artist}`;
		  // still: playing, but not moving yet (Apple Music fetching the song it just started)
		  const livePos = (m, now) => m.pos + (m.status === 'Playing' && !m.still ? now - m.at : 0);
		  function ask(status, pos, check) {
		    const now = Date.now(), prev = want && now < want.until && want.song === songOf(media) ? want : null;
		    want = { song: songOf(media), status, pos: Math.max(0, Math.round(pos)), at: now, until: now + HOLD,
		      checkStatus: check === 'status' || !!prev?.checkStatus, checkPos: check === 'pos' || !!prev?.checkPos };
		    media = { ...media, status, pos: want.pos, at: now, still: false };
		    clearTimeout(wantTimer);
		    wantTimer = setTimeout(() => {   // the player never showed it: what it reports stands
		      if (lifetime.signal.aborted || !want || Date.now() < want.until) return;
		      want = null;
		      if (raw && media) { setMedia(raw, cover); background(); kick(); island?.update(); glow.update(); }
		    }, HOLD + 30);
		  }
		  function held(m) {
		    raw = m;
		    if (!want) return m;
		    const now = Date.now();
		    if (!m || songOf(m) !== want.song || now > want.until) { want = null; return m; }
		    const statusOk = !want.checkStatus || m.status === want.status;
		    const posOk = !want.checkPos || Math.abs(livePos(m, now) - livePos(want, now)) < 1500;
		    if (statusOk && posOk) { want = null; return m; }
		    return { ...m, status: want.status, pos: want.pos, at: want.at, still: false };
		  }
		  function expectLyrics() { expect = Date.now() + LYRICS_WAIT; setTimeout(kick, LYRICS_WAIT + 50); }
		  function setMedia(m, c) {
		    media = m; cover = c;
		    if (!m) heard = false;
		    else if (m.status === 'Playing') heard = true;   // the background comes in once the music has played
		    const key = m && `${m.app}\u0000${m.title}\u0000${m.artist}`;
		    if (key && song && key !== song) tail?.songChange();
		    if (key) song = key;
		  }

		  // ------------------------------------------------------------------ stream from the host
		  async function watch() {
		    let delay = 500;
		    while (!lifetime.signal.aborted) {
		      try {
		        let synced = false;
		        for await (const ev of remote.dshMusic.watch(lifetime.signal)) {
		          delay = 500;
		          if (ev?.t === 'state') {
		            if (ev.media === null && media) {
		              if (!gone) gone = setTimeout(() => { gone = 0; setMedia(null, null); background(); kick(); }, MEDIA_GRACE);
		            } else { clearTimeout(gone); gone = 0; setMedia(held(ev.media), ev.cover); }
		            aiIdle = !!ev.aiIdle; mood = ev.mood ?? null;
		            lyricsStatus = ev.lyricsStatus ?? null;
		            if (lyricsStatus === 'none' || lyricsStatus === 'idle') expect = 0;   // this song has none
		            else if (lyricsStatus === 'searching' && !lyrics && !expect && live(media)) expectLyrics();
		            // on (re)connecting, put the host right about the approval card: it may still hold the music down for
		            // one this page no longer shows (a reload), or have let go while one is still waiting
		            if (!synced) { synced = true; waiting = awaitingApproval(); if (!!ev.waiting !== waiting) command(waiting ? 'approval-on' : 'approval-off'); }
		            const nextSettings = ev.settings && { ...ev.settings, beatSupported: ev.beatSupported !== false };
		            if (nextSettings && JSON.stringify(nextSettings) !== JSON.stringify(settings)) { settings = nextSettings; for (const f of settingsListeners) f(); }
		            background();
		            island?.update();
		            glow.update();
		          } else if (ev?.t === 'lyrics') {
		            if (ev.lyrics) expect = 0;
		            else if (lyricRow()) expectLyrics();
		            lyrics = ev.lyrics;
		            island?.update();
		          }
		          else if (ev?.t === 'beat') {
		            if (settings.beat !== false && !reduced.matches) bg?.view.pulse(ev.s);   // the flow rushes on each kick
		            tail?.beat(ev.s);
		            for (const f of beatListeners) f(ev.s);
		            for (const s of strips) s._bars?.beat(ev.s);   // the capsule's bars, and the island's
		            island?.beat(ev.s);
		            glow.beat(ev.s);
		            continue;
		          }
		          kick();
		        }
		      } catch { /* reconnect below */ }
		      if (lifetime.signal.aborted) return;
		      await new Promise((r) => setTimeout(r, delay));
		      delay = Math.min(delay * 2, 10000);
		    }
		  }
		  const command = (action) => { try { remote.dshMusic.command(action, lifetime.signal)?.catch?.(() => {}); } catch { } };
		  const setSettings = (patch) => {
		    settings = { ...settings, ...patch, offsets: { ...settings.offsets, ...patch.offsets } };
		    for (const f of settingsListeners) f();
		    command(`set ${JSON.stringify(patch)}`);
		    background(); kick(); glow.update();
		  };

		  // ------------------------------------------------------------------ AI state from the page
		  // Working: the running indicator is up. Waiting for you: an approval card that has not been answered yet
		  // (ui-approval marks it data-approval-key, aria-busy once answered).
		  const indicators = () => document.querySelectorAll('[data-chat-running]');
		  let waiting = false;
		  const awaitingApproval = () => !!document.querySelector('[data-approval-key]:not([aria-busy="true"])');
		  function checkBusy() {
		    const now = indicators().length > 0;
		    if (now !== busy) {
		      if (busy !== null || now) command(now ? 'ai-busy' : 'ai-idle');   // no "idle" before a turn has been seen
		      busy = now;
		      kick();
		    }
		    const wait = awaitingApproval();
		    if (wait !== waiting) { waiting = wait; command(wait ? 'approval-on' : 'approval-off'); }
		  }

		  // ------------------------------------------------------------------ Music Coding: your typing and dictation
		  // Typing in the composer brings the music back in proportion to its pace (about six characters a second is full);
		  // a block of text arriving at once (pasted, or dictated by Typeless) brings it back in full.
		  const keys = [];
		  let sentTyping = 0, typingTimer = 0;
		  function onInput(e) {
		    if (!settings.musicCoding || !aiIdle) return;
		    const target = e.target;
		    if (!(target instanceof Element) || !target.closest('[data-conversation-content]')) return;
		    if (!(target.isContentEditable || target.tagName === 'TEXTAREA')) return;
		    const text = e.data ?? '';
		    if (/^insertFrom(Paste|Drop)/.test(e.inputType ?? '') || text.length > 24) { command('swell'); return; }
		    keys.push(performance.now());
		    if (!typingTimer) typingTimer = setInterval(typingTick, 400);
		  }
		  function typingTick() {
		    const now = performance.now();
		    while (keys.length && now - keys[0] > 3000) keys.shift();
		    const energy = Math.min(1, keys.length / 3 / 6);
		    if (Math.abs(energy - sentTyping) >= 0.05 || (energy === 0 && sentTyping !== 0)) { sentTyping = energy; command(`typing ${energy.toFixed(2)}`); }
		    if (!keys.length) { clearInterval(typingTimer); typingTimer = 0; }
		  }

		  // ------------------------------------------------------------------ where the song is
		  // Lyrics turned off in the settings, a live cut with no lyrics timed for it (nameOnly), or a player that tells no
		  // place in the song (noPos: KuGou, a build whose place the bridge cannot read): no lyrics show, the row names the
		  // song while it plays.
		  const lyricsOn = () => settings.lyrics !== false && !lyrics?.nameOnly && !media?.noPos;
		  const playing = () => !!(lyricsOn() && media && media.status === 'Playing' && lyrics?.lines?.length && !lyrics.instrumental);
		  // the lyric row: while a song plays. With lyrics it shows them; while they are on their way, and for a song that has
		  // none, it names the song (DSH's readings come up under the pointer, as with lyrics).
		  const lyricRow = () => !media?.changing && live(media);
		  const position = () => media.pos + (media.still ? 0 : Date.now() - media.at) + (settings.offsets?.[media.proc] ?? 0);
		  function lineAt(pos) {
		    let i = -1;
		    for (let k = 0; k < lyrics.lines.length && lyrics.lines[k].t <= pos; k++) i = k;
		    return i;
		  }

		  // ------------------------------------------------------------------ shown again as it was
		  // What the composer row shows (its mode) and since when, and the line the indicators show. DSH rebuilds the composer
		  // row and the running indicator often while the music goes on (another session, back from another page, the plugin
		  // reloading): a new one that comes up while these have not changed shows them at once, with no fade or motion in.
		  // Fades and motion are for the music changing.
		  let rowMode, rowSince = -Infinity, indKey = null;
		  const lineKey = (l) => l && `${l.t}\u0000${l.text}`;
		  // A song change passes through Stopped and Changing (QQ Music) and a moment with no lyrics: the row keeps showing
		  // the lyric (the song's name, until its lyrics come) through up to ROW_HOLD of that, so it and the context line do
		  // not fold and come back. A pause folds it at once.
		  const ROW_HOLD = 1500;
		  let offSince = 0;
		  function syncRow() {
		    let m = media === undefined ? undefined : whaleOwnsLyrics ? 'off' : lyricRow() ? 'lyric' : media === null ? 'idle' : 'off';   // undefined: no report yet
		    if (!whaleOwnsLyrics && rowMode === 'lyric' && m === 'off' && media?.status !== 'Paused' && !media?.changing) {
		      const now = performance.now();
		      if (!offSince) { offSince = now; setTimeout(kick, ROW_HOLD + 30); }
		      if (now - offSince < ROW_HOLD) m = 'lyric';
		    } else if (m === 'lyric') offSince = 0;
		    if (m !== rowMode) { rowMode = m; rowSince = performance.now(); }
		    return m;
		  }
		  function holdStill(e) {
		    e.setAttribute('data-dshmu-still', '');
		    requestAnimationFrame(() => requestAnimationFrame(() => e.removeAttribute('data-dshmu-still')));
		  }

		  // ------------------------------------------------------------------ the running indicator
		  // One persistent shimmer per indicator, so the sweep keeps its rhythm across lines; only the text inside changes.
		  // It lies over DSH's label where the label starts (measured once; the icon before it has a fixed size).
		  function shimmerOf(host) {
		    let slot = host.querySelector('.dshmu-ts');
		    if (!slot) {
		      const label = host.querySelector('[class*="runningText"]');
		      if (!label) return null;
		      slot = el('dshmu-ts');
		      slot.setAttribute('aria-hidden', 'true');
		      el('dshmu-c', slot);
		      el('dshmu-h dshmu-c', el('dshmu-s', el('dshmu-d', slot)));
		      label.after(slot);
		      slot.style.setProperty('--dshmu-ts-x', `${label.offsetLeft}px`);
		      slot.style.setProperty('--dshmu-ts-y', `${label.offsetTop}px`);
		    }
		    return slot;
		  }
		  // The line an indicator shows at pos: the one being sung, and it stays through the pause after it; in a long break
		  // (an instrumental over 9 s to the next line) DSH's label comes back 6 s in, until the next line.
		  function indicatorLine(pos, i) {
		    if (i < 0) return null;
		    const l = lyrics.lines[i], end = l.t + l.d, next = lyrics.lines[i + 1]?.t ?? (media.dur || Infinity);
		    return next - end > 9000 && pos > end + 6000 ? null : l;
		  }
		  function paintIndicator(host, pos, l) {
		    if (whaleOwnsLyrics) l = null;
		    const fresh = !host.querySelector('.dshmu-ts');
		    const slot = l && shimmerOf(host);
		    if (fresh && slot && lineKey(l) === indKey) holdStill(host);   // a new indicator showing the line the last one did
		    host.classList.toggle('dshmu-on', !!slot);
		    if (!slot) return;
		    if (slot._l !== l) {
		      const first = !slot._l;
		      slot._l = l;
		      slot.firstChild.replaceChildren(...wordSpans(l));
		      slot.querySelector('.dshmu-h').textContent = wordsOf(l).map((w) => w[2]).join('');
		      if (!first) restart(slot);   // the next line slides in; the first one fades in over the label
		    }
		    paint(slot.firstChild, pos);
		  }

		  // ------------------------------------------------------------------ the composer row entries
		  // Modes: 'lyric' while a song plays (the line stays up through short gaps; before the first line, while the lyrics
		  // are on their way, and for a song with none, it names the song), 'idle' while no player reports anything, otherwise
		  // 'off'.
		  // The button beside DSH's readings: play/pause, or with nothing playing, start the player last used.
		  function buildStrip(s) {
		    const lyric = el('dshmu-pill dshmu-lyric', s);
		    el('dshmu-cover', lyric, 'img').alt = '';
		    el('dshmu-line', lyric);
		    const ctrl = el('dshmu-ctrl', s);
		    const pp = el('dshmu-ib dshmu-pp', ctrl, 'button');
		    pp.type = 'button';
		    // A mouse press must not leave focus on a button: focus inside the row keeps the readings up (:focus-within),
		    // so the lyric would not come back when the pointer leaves. Keyboard focus still works as usual.
		    pp.addEventListener('mousedown', (e) => e.preventDefault());
		    pp.addEventListener('click', () => { if (!media) command('launch'); else toggle(); });
		    const capsule = el('dshmu-cap', ctrl, 'button');
		    capsule.type = 'button';
		    capsule.addEventListener('mousedown', (e) => e.preventDefault());
		    // the island (island.js) is set aside for now: without it the capsule plays and pauses, like the button on it
		    if (typeof createIsland === 'function') { capsule.setAttribute('aria-haspopup', 'dialog'); capsule.setAttribute('aria-expanded', 'false'); }
		    capsule.addEventListener('click', () => { if (island) island.toggle(capsule); else if (media) toggle(); });
		    const art = el('dshmu-cap-art', capsule);
		    el('', art, 'img').alt = '';
		    art.insertAdjacentHTML('beforeend', ICON_NOTE);
		    const eq = el('dshmu-eq', capsule);
		    for (let k = 0; k < 4; k++) el('', eq, 'i');
		    s._bars = createBars([...eq.children]);
		    for (const d of [-1, 1]) {
		      const h = el('dshmu-cap-hint', capsule, 'span');
		      h.dataset.d = String(d); h.setAttribute('aria-hidden', 'true');
		      h.innerHTML = `<svg viewBox="0 0 3 6"><path d="${d < 0 ? 'M2.6.5.4 3l2.2 2.5' : 'M.4.5 2.6 3 .4 5.5'}" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
		    }
		    // the wheel anywhere on the controls: the play / pause button lies on the capsule's cover, playing or paused
		    ctrl.addEventListener('wheel', (e) => {
		      if (!media) return;
		      e.preventDefault();
		      const d = wheelSkip(e);
		      if (!d) return;
		      const h = capsule.querySelector(`.dshmu-cap-hint[data-d="${d}"]`);
		      h.setAttribute('data-flick', ''); clearTimeout(h._flick);
		      h._flick = setTimeout(() => h.removeAttribute('data-flick'), 160);
		    }, { passive: false });
		  }
		  function toggle() {
		    const on = media.status === 'Playing';
		    ask(on ? 'Paused' : 'Playing', livePos(media, Date.now()), 'status');   // answer the click at once
		    command('toggle'); background(); kick(); island?.update(); glow.update();
		  }
		  function paintStrip(s, pos, i) {
		    if (!s.firstChild) buildStrip(s);
		    const mode = syncRow();
		    let still = false;
		    if (!s._painted && mode !== undefined) {
		      s._painted = true;
		      // DSH built this row while the row's state went on unchanged: show it as it is, without fading in
		      if (rowSince < s._born) { still = true; const dock = s.closest('[data-composer-dock]'); if (dock) holdStill(dock); }
		    }
		    if (mode === undefined) delete s.dataset.mode;
		    else if (s.dataset.mode !== mode) s.dataset.mode = mode;
		    const pp = s.querySelector('.dshmu-pp'), state = media === null ? 'play' : media?.status === 'Playing' ? 'pause' : 'resume';
		    if (pp.dataset.state !== state) {
		      pp.dataset.state = state;
		      pp.innerHTML = state === 'pause' ? ICON_PAUSE : ICON_PLAY;
		      if (state === 'play') pp.removeAttribute('title'); else pp.title = t(state);   // no words on the start button
		      pp.setAttribute('aria-label', t(state));
		    }
		    const play = !media ? 'none' : media.status === 'Playing' ? 'playing' : 'paused';
		    if (s.dataset.play !== play) s.dataset.play = play;
		    const cap = s.querySelector('.dshmu-cap');
		    if (cap._cover !== cover) {
		      const img = cap.querySelector('.dshmu-cap-art > img');
		      // a new song's cover slides in the way the song went, as on the island (not a late cover for the same song)
		      const dir = cap._cover && cover && cap._coverSong !== undefined && cap._coverSong !== song && !reduced.matches ? skipDir() : 0;
		      if (dir) {
		        const old = img.cloneNode(), ease = 'cubic-bezier(.2, .8, .2, 1)';
		        img.after(old);
		        old.animate([{ transform: 'none' }, { transform: `translateX(${-dir * 100}%)` }], { duration: 320, easing: ease, fill: 'forwards' })
		          .finished.then(() => old.remove(), () => old.remove());
		        img.animate([{ transform: `translateX(${dir * 100}%)` }, { transform: 'none' }], { duration: 320, easing: ease });
		      }
		      cap._cover = cover; cap._coverSong = song;
		      img.hidden = !cover; if (cover) img.src = cover;
		      cap.firstChild.toggleAttribute('data-blank', !cover);
		    }
		    const capLabel = media ? t(media.status === 'Playing' ? 'nowPlaying' : 'pausedSong', { title: media.title ?? '' }) : '';
		    if (cap.getAttribute('aria-label') !== capLabel) cap.setAttribute('aria-label', capLabel);
		    const dock = s.closest('[data-composer-dock]');
		    if (dock && ctxLine.update(dock, mode === 'lyric' && !dock.matches(':hover, :focus-within') && !dock.querySelector('[aria-expanded="true"]'), still)) moving = true;
		    if (mode !== 'lyric') return;   // the lyric keeps its last words while it fades out
		    const img = s.querySelector('.dshmu-cover'), line = s.querySelector('.dshmu-line');
		    if (img._src !== cover) { img._src = cover; if (cover) img.src = cover; img.hidden = !cover; }
		    const l = i >= 0 ? lyrics.lines[i] : null;
		    const showTr = settings.translation !== false;
		    if (line._l !== l || line._lyrics !== lyrics || (!l && line._title !== media.title) || line._tr !== showTr) {
		      const w0 = still ? 0 : ownWidth(line.parentElement);
		      line._l = l; line._lyrics = lyrics; line._title = media.title; line._tr = showTr;
		      const words = el('dshmu-words');
		      if (l) words.append(...wordSpans(l)); else words.textContent = [media.title, media.artist].filter(Boolean).join(' · ');
		      line.replaceChildren(words);
		      if (l?.tr && showTr) { el('dshmu-sep', line).textContent = '·'; el('dshmu-tr', line).textContent = l.tr; }
		      const newSong = line._song !== undefined && line._song !== song;
		      line._song = song;
		      line.classList.remove('dshmu-in', 'dshmu-from-r', 'dshmu-from-l');
		      restart(line, newSong ? (skipDir() < 0 ? 'dshmu-from-l' : 'dshmu-from-r') : 'dshmu-in');
		      glideWidth(line.parentElement, w0);
		    }
		    if (l) paint(line.firstChild, pos);
		  }

		  // The lyric sits centred on the row, so a new line (or song) of another length would move its cover and both ends at
		  // once: from the width it had, it glides to the new one instead (the CSS transition on width), then lets go.
		  // an element's width in its own px (the settings page's preview shows the row scaled down)
		  function ownWidth(e) {
		    const w = e.getBoundingClientRect().width, k = e.offsetWidth ? w / e.offsetWidth : 1;
		    return Math.abs(k - 1) < 0.02 ? w : e.offsetWidth;
		  }
		  function glideWidth(e, w0) {
		    clearTimeout(e._glide);
		    e.style.width = '';
		    const w1 = ownWidth(e);
		    if (!w0 || !w1 || Math.abs(w1 - w0) < 1 || reduced.matches) { e.removeAttribute('data-dshmu-glide'); return; }
		    e.setAttribute('data-dshmu-glide', '');
		    e.style.transition = 'none';
		    e.style.width = `${w0}px`;
		    void e.offsetWidth;
		    e.style.transition = '';
		    e.style.width = `${w1}px`;
		    e._glide = setTimeout(() => { e.style.width = ''; e.removeAttribute('data-dshmu-glide'); }, 320);
		  }

		  // A subagent's chat in the right sidebar has a composer of its own: that one stays as DSH draws it.
		  const embedded = (e) => !!e.closest('[data-sidebar-chat]');
		  function Strip() {
		    const ref = React.useRef(null);
		    // painted before the browser shows the new row, so a rebuilt row never shows DSH's readings for a frame first
		    (React.useLayoutEffect ?? React.useEffect)(() => {
		      const s = ref.current;
		      if (embedded(s)) { s.style.display = 'none'; return undefined; }
		      s._born = performance.now();
		      strips.add(s);
		      const on = playing(), pos = on ? position() : 0;
		      paintStrip(s, pos, on ? lineAt(pos) : -1);
		      kick();
		      const dock = s.closest('[data-composer-dock]');
		      return () => { strips.delete(s); if (dock) ctxLine.forget(dock); };
		    }, []);
		    return h('span', { ref, className: 'dshmu-strip' });
		  }

		  // ------------------------------------------------------------------ the settings page's preview
		  // DSH shows the plugin manager in the conversation's place, so the preview is a copy: of the window as it is (its
		  // sidebar and frame), with the conversation as it last looked put back where the page is. The conversation is
		  // copied every few seconds while it shows (one in progress preferred over a new session's), and the copy is
		  // cleaned of this plugin's own things, which then run live on it: a lyric row of its own in the composer row, the
		  // running indicator, the window's edge, the cover background, the ring in a new session. Its DSH markers are renamed
		  // so neither DSH nor this plugin takes it for the real page (an approval card in it does not hold the music down).
		  const pv = { active: null, hero: null, box: null, strip: null, edge: null, ring: null, card: null, bgc: null, bgl: null, ro: null };
		  // The copy leaves out what the preview drops anyway (shapeConversation): the chat's history and every message but
		  // the first, so a long conversation is not copied whole every few seconds.
		  function lightCopy(main, c) {
		    const column = [...c.querySelectorAll('[data-chat-flow]')].find((e) => !e.hasAttribute('data-step-process-content'));
		    const flow = column && (column.querySelector('[data-slot="conversation.chat.flow"]') ?? column);
		    const dropped = (e) => { const x = e.closest('[data-chat-history], [data-text-interaction-surface]'); return !!x && !!column?.contains(x); };
		    const bubble = flow && [...flow.querySelectorAll('[data-message-bubble]')].find((b) => !dropped(b));
		    const item = bubble?.closest('[data-chat-flow-kind]');
		    const keep = item && flow.contains(item) && item !== flow ? item : null;
		    const copy = (n) => {
		      if (n.nodeType === 1 && column?.contains(n) && n.matches('[data-chat-history], [data-text-interaction-surface]')) return null;
		      if (n === flow) { const f = n.cloneNode(false); if (keep) f.append(keep.cloneNode(true)); return f; }
		      const out = n.cloneNode(false);
		      for (const ch of n.childNodes) { const k = copy(ch); if (k) out.append(k); }
		      return out;
		    };
		    return copy(main);
		  }
		  function snapConversation() {
		    if (document.hidden) return;
		    const c = [...document.querySelectorAll('[data-conversation-content]')].find((e) => !embedded(e));
		    const main = c?.closest('[data-slot="main"]');
		    if (!main) return;
		    const phase = c.getAttribute('data-content-phase') ?? c.closest('[data-phase]')?.getAttribute('data-phase');
		    if (phase === 'hero') pv.hero = lightCopy(main, c);
		    else {
		      pv.active = lightCopy(main, c);
		      // DSH shows the session's title as "<title> — <product>": it is replaced in the copy
		      const dt = document.title, k = dt.lastIndexOf(' — ');
		      pv.title = k > 0 ? dt.slice(0, k).trim() : null;
		    }
		    const run = document.querySelector('[data-chat-running]:not([data-holding])');
		    if (run && !embedded(run)) pv.running = run.cloneNode(true);
		  }
		  // A running indicator as DSH draws it (RunningStatus, ui-chat), for when none has been seen yet: DSH's own CSS
		  // module classes, found by the one that only its running whale has.
		  const WHALE_PATH = 'M8.844 13.742C8.967 12.328 8.45 10.4 8.45 9.65C8.45 8.94 8.88 8.43 9.6 8.43C11.285 8.43 12.106 8.281 12.685 8.104C13.71 7.791 14.585 6.768 15.055 5.945C15.137 5.803 14.99 5.641 14.829 5.671C13.829 5.86 12.828 5.376 11.827 4.978C10.659 4.514 9.491 4.707 8.935 4.876C8.805 4.915 8.658 4.819 8.636 4.686C8.468 3.643 7.405 2.615 5.498 2.238C4.54 2.048 3.748 1.574 3.347 1.202C3.252 1.113 3.088 1.125 3.03 1.242C2.628 2.059 2.168 3.82 5.248 6.115C5.82 6.494 6.31 6.785 6.574 7.637C6.72 8.104 6.157 9.168 6.061 9.368C5.157 11.27 5.089 12.19 4.926 13.742';
		  function runningIndicator() {
		    let hash = null;
		    for (const sheet of document.styleSheets) {
		      let rules; try { rules = sheet.cssRules; } catch { continue; }
		      for (const r of rules) { const m = /\.([\w-]+)_runningWhaleAnimated(?![\w-])/.exec(r.selectorText ?? ''); if (m) { hash = m[1]; break; } }
		      if (hash) break;
		    }
		    if (!hash) return null;
		    const c = (n) => `${hash}_${n}`;
		    const run = el(c('running'), null, 'div');
		    run.innerHTML = `<span class="${c('runningDivider')}" aria-hidden="true"></span><span class="${c('runningContent')}"><span class="${c('runningIcon')}" aria-hidden="true">`
		      + `<span class="${c('runningWhaleAnimated')}"></span><svg class="${c('runningWhaleStill')}" width="100%" height="100%" viewBox="0 0 16 16" fill="none"><path d="${WHALE_PATH}" stroke="currentColor" stroke-width="1"/></svg>`
		      + `</span><span class="${c('runningText')}">Deep diving ···</span></span>`;
		    return run;
		  }
		  const textNodes = (root) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), out = []; while (w.nextNode()) out.push(w.currentNode); return out; };
		  // The copied conversation keeps nothing of the real chat: one message of the preview's own (its title in place of
		  // the session's), and the AI at work on it, the running indicator after it.
		  function shapeConversation(copy) {
		    const msg = t('previewMessage');
		    if (pv.title) for (const n of textNodes(copy)) if (n.nodeValue.trim() === pv.title) n.nodeValue = msg;
		    // the sidebar's folders and sessions: made-up names (the selected session is the preview's message), no times
		    const made = t('previewSessions').split('|'), folders = t('previewFolders').split('|');
		    [...copy.querySelectorAll('[data-row-key^="workspace:"]')].forEach((row, i) => {
		      const title = row.querySelector('[class*="_title"]');
		      if (title) title.textContent = folders[i % folders.length];
		    });
		    [...copy.querySelectorAll('[data-row-key^="session:"]')].forEach((row, i) => {
		      const title = row.querySelector('[class*="_title"]') ?? row.querySelector(':scope > span:nth-of-type(2)');
		      if (title) title.textContent = /_selected(\s|$)/.test(row.className) ? msg : made[i % made.length];
		      for (const n of textNodes(row)) if (!title?.contains(n) && /^\s*\d+\s*[a-z\u4e00-\u9fff]{1,3}\s*$/i.test(n.nodeValue)) n.nodeValue = '';
		    });
		    const conv = copy.querySelector('[data-dshmu-pv-content]');
		    const column = conv && [...conv.querySelectorAll('[data-chat-flow]')].find((e) => !e.hasAttribute('data-step-process-content'));
		    if (!column) return;
		    column.querySelectorAll('[data-chat-history], [data-text-interaction-surface]').forEach((e) => e.remove());
		    const flow = column.querySelector('[data-slot="conversation.chat.flow"]') ?? column;
		    const item = flow.querySelector('[data-message-bubble]')?.closest('[data-chat-flow-kind]') ?? null;
		    flow.replaceChildren();
		    if (item) {
		      item.querySelectorAll('[data-message-attachments]').forEach((e) => e.remove());
		      item.querySelector('[data-message-bubble]').textContent = msg;
		      flow.append(item);
		    }
		    const run = pv.running?.cloneNode(true) ?? runningIndicator();
		    if (run) {
		      cleanCopy(run);
		      run.removeAttribute('data-chat-running'); run.removeAttribute('data-holding'); run.removeAttribute('aria-hidden');
		      for (const k of [...run.classList]) if (k.startsWith('dshmu-')) run.classList.remove(k);
		      run.setAttribute('data-dshmu-pv-running', '');
		      flow.append(run);
		    }
		  }
		  const snapTimer = setInterval(snapConversation, 3000);
		  if (globalThis.__dshmuTestHooks) Object.assign(globalThis.__dshmuTestHooks, { mountPreview, snapConversation });   // tools/samples/harness.html ?settings=1
		  const RENAME = { 'data-conversation-content': 'data-dshmu-pv-content', 'data-composer-card': 'data-dshmu-pv-card', 'data-chat-running': 'data-dshmu-pv-running' };
		  function cleanCopy(root) {
		    for (const e of [...root.querySelectorAll('*')]) {
		      const first = (e.getAttribute('class') ?? '').split(' ')[0];
		      if (first.startsWith('dshmu-') || e.matches('canvas, video, iframe, .dshm-whale')) { e.remove(); continue; }
		      for (const a of [...e.attributes]) {
		        if (a.name.startsWith('data-dshmu-') || ['id', 'data-approval-key', 'contenteditable', 'autofocus'].includes(a.name)) e.removeAttribute(a.name);
		        else if (RENAME[a.name]) { e.setAttribute(RENAME[a.name], a.value); e.removeAttribute(a.name); }
		      }
		      for (const c of [...(e.classList ?? [])]) if (c.startsWith('dshmu-')) e.classList.remove(c);
		      if (e.matches('a, button, input, textarea, select, [tabindex]')) e.setAttribute('tabindex', '-1');
		    }
		  }
		  function mountPreview(box) {
		    const app = document.querySelector('body > :has([data-shell-bottom])');
		    const src = pv.active ?? pv.hero;
		    const copy = app?.cloneNode(true), main = copy?.querySelector('[data-slot="main"]');
		    if (!src || !main) {
		      const none = el('dshmu-pv-none', null, 'div');
		      none.textContent = t('previewNone');
		      box.replaceChildren(none);
		      return () => box.replaceChildren();
		    }
		    main.replaceWith(src.cloneNode(true));
		    cleanCopy(copy);
		    shapeConversation(copy);
		    copy.classList.add('dshmu-pv-app');
		    copy.setAttribute('aria-hidden', 'true');
		    const W = Math.min(innerWidth, 960), H = Math.round(W * 0.46);
		    const frame = el('dshmu-pv', null, 'div'), back = el('dshmu-pv-bg', frame, 'div'), scale = el('dshmu-pv-scale', frame, 'div');
		    pv.bgc = el('', back, 'canvas'); el('dshmu-veil', back, 'div'); pv.bgl = back;
		    scale.style.width = `${W}px`; scale.style.height = `${H}px`;
		    scale.append(copy);
		    pv.edge = el('dshmu-pv-edge', scale, 'div');
		    // a lyric row of its own in the copied composer row (the real one's code paints it, hover and all)
		    const slot = copy.querySelector('[data-slot="conversation.composer.dock"]');
		    if (slot) { const st = el('dshmu-strip', null); slot.prepend(st); st._born = performance.now(); strips.add(st); pv.strip = st; }
		    // the ring round the copied composer, for a new session's look
		    pv.card = copy.querySelector('[data-content-phase="hero"] [data-dshmu-pv-card], [data-phase="hero"] [data-dshmu-pv-card]');
		    if (pv.card) {
		      pv.card.parentElement.style.position = 'relative';
		      pv.ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		      pv.ring.setAttribute('class', 'dshmu-pv-ring');
		      pv.ring.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
		      pv.card.parentElement.append(pv.ring);
		    }
		    box.replaceChildren(frame);
		    const fit = () => { const w = box.clientWidth; frame.style.height = `${Math.round((w * H) / W)}px`; scale.style.transform = `scale(${w / W})`; };
		    fit();
		    pv.ro = new ResizeObserver(fit); pv.ro.observe(box);
		    pv.box = box;
		    kick();
		    return () => {
		      pv.ro?.disconnect();
		      if (pv.strip) strips.delete(pv.strip);
		      Object.assign(pv, { box: null, strip: null, edge: null, ring: null, card: null, bgc: null, bgl: null, ro: null });
		      box.replaceChildren();
		    };
		  }
		  function paintPreview() {
		    if (!pv.box) return;
		    // the cover background: the real layer's picture, as strong as the real layer shows now
		    const real = bg?.layer;
		    const shown = real ? Number(real.style.opacity || 0) : 0;
		    pv.bgl.style.opacity = String(shown);
		    if (shown > 0) {
		      const from = real.querySelector('canvas');
		      if (pv.bgc.width !== from.width || pv.bgc.height !== from.height) { pv.bgc.width = from.width; pv.bgc.height = from.height; }
		      pv.bgc.getContext('2d').drawImage(from, 0, 0);
		    }
		    pv.edge.style.opacity = String(pv.card ? 0 : glow.edgeOpacity());
		    if (pv.ring) {
		      pv.ring.firstChild.setAttribute('d', glow.ringPath(pv.card));
		      pv.ring.style.opacity = media?.status === 'Playing' ? String(0.42 + 0.58 * glow.level()) : '0';
		    }
		  }
		  function Preview() {
		    const ref = React.useRef(null);
		    React.useEffect(() => mountPreview(ref.current), []);
		    return h('div', { ref, className: 'dshmu-pv-box' });
		  }

		  // ------------------------------------------------------------------ settings page
		  // The lyric timing field. Held as typed: a number field reads "" while it holds "-" or "1." on the way to a number,
		  // and setting it from the saved value then would wipe what is being typed. Back to the saved value on leaving it.
		  function OffsetInput({ player, value, label }) {
		    const [text, setText] = React.useState(String(value));
		    React.useEffect(() => { setText((cur) => (cur !== '' && Number(cur) === value ? cur : String(value))); }, [player, value]);
		    return h(Input, { type: 'number', step: 100, value: text, 'aria-label': label,
		      onChange: (e) => {
		        const v = e.target.value;
		        setText(v);
		        if (v.trim() !== '' && Number.isFinite(Number(v))) setSettings({ offsets: { [player]: Math.round(Number(v)) } });
		      },
		      onBlur: () => setText(String(value)) });
		  }
		  const useSettings = () => React.useSyncExternalStore((f) => { settingsListeners.add(f); return () => settingsListeners.delete(f); }, () => settings);
		  function Settings({ view }) {
		    const s = useSettings();
		    const [pick, setPick] = React.useState(null);   // the player whose lyric timing is shown
		    const bgName = s.backdrop === 0 ? 'off' : s.backdrop < 0.26 ? 'light' : s.backdrop < 0.4 ? 'medium' : 'strong';
		    if (view === 'summary') return MUSIC_CODING ? t('summary', { mc: s.musicCoding ? t('on') : t('off'), bg: t(bgName) }) : t('summaryBg', { bg: t(bgName) });
		    const row = (label, hint, control) => h('div', { className: 'dshmu-row' },
		      h('span', null, h('span', null, label), hint ? h('span', { className: 'dshmu-hint' }, hint) : null), control);
		    const seg = (id, label, value, options, onChange) => h(SegmentedControl, { id: `dshmu-${id}`, label, value, options, onChange });
		    // the player playing now first, then those with a timing set, then the common ones
		    const players = Array.from(new Set([media?.proc, ...Object.keys(s.offsets ?? {}).filter((p) => s.offsets[p]), 'Spotify', 'cloudmusic', 'QQMusic', 'KuGou'].filter(Boolean)));
		    const player = players.includes(pick) ? pick : players[0];
		    const playerName = (p) => { const k = `player_${p}`, v = t(k); return v && v !== k ? v : p; };
		    const signed = (v) => `${v > 0 ? '+' : ''}${v}`;
		    const duck = Math.round((s.duck ?? 0.5) * 100);
		    return h('div', { className: 'dshmu-set' },
		      view === 'page' && h(Preview),
		      MUSIC_CODING && row(t('musicCoding'), t('musicCodingHint'), h(Switch, { checked: !!s.musicCoding, label: t('musicCoding'), onChange: (v) => setSettings({ musicCoding: v }) })),
		      row(t('backdrop'), t('backdropHint'), seg('bg', t('backdrop'), bgName,
		        ['off', 'light', 'medium', 'strong'].map((v) => ({ value: v, label: t(v) })),
		        (v) => setSettings({ backdrop: { off: 0, light: 0.2, medium: 0.32, strong: 0.5 }[v] }))),
		      row(t('lyricsOn'), t('lyricsOnHint'), h(Switch, { checked: s.lyrics !== false, label: t('lyricsOn'), onChange: (v) => setSettings({ lyrics: v }) })),
		      row(t('translation'), t('translationHint'), h(Switch, { checked: s.translation !== false, disabled: s.lyrics === false, label: t('translation'), onChange: (v) => setSettings({ translation: v }) })),
		      row(t('edgeGlow'), t('edgeGlowHint'), h(Switch, { checked: s.edgeGlow !== false, label: t('edgeGlow'), onChange: (v) => setSettings({ edgeGlow: v }) })),
		      row(t('duck'), t('duckHint'), h('label', { className: 'dshmu-range' },
		        h('input', { type: 'range', min: 0, max: 100, step: 5, value: duck, 'aria-label': t('duck'), onChange: (e) => setSettings({ duck: Number(e.target.value) / 100 }) }),
		        h('span', null, `${duck}%`))),
		      MUSIC_CODING && row(t('fadeIn'), null, seg('fade', t('fadeIn'), String(s.fadeIn ?? 8),
		        ['5', '8', '10'].map((v) => ({ value: v, label: `${v}s` })), (v) => setSettings({ fadeIn: Number(v) }))),
		      row(t('beat'), t(s.beatSupported === false ? 'beatUnavailable' : 'beatHint'), h(Switch, { checked: s.beatSupported !== false && s.beat !== false, disabled: s.beatSupported === false, label: t('beat'), onChange: (v) => setSettings({ beat: v }) })),
		      row(t('offsets'), t('offsetsHint'), h('div', { className: 'dshmu-offsets' },
		        h('select', { className: 'dshmu-select', value: player, 'aria-label': t('offsetsPlayer'), onChange: (e) => setPick(e.target.value) },
		          players.map((p) => h('option', { key: p, value: p }, s.offsets?.[p] ? `${playerName(p)}（${signed(s.offsets[p])}）` : playerName(p)))),
		        h(OffsetInput, { player, value: s.offsets?.[player] ?? 0, label: `${t('offsets')} · ${playerName(player)}` }))),
		      MUSIC_CODING && row(t('model'), t('modelHint'), h(Input, { value: s.moodModel ?? 'haiku', 'aria-label': t('model'), style: { width: 160 },
		        onChange: (e) => setSettings({ moodModel: e.target.value || 'haiku' }) })),
		    );
		  }

		  // ------------------------------------------------------------------ cover background behind the window
		  // Comes in once the music has played (not while a player merely sits there paused), stays through pauses holding
		  // still, and goes when the player does. The layer's opacity and the sidebar's tint move together (bgSet), BG_MS each
		  // way, eased; the flow eases to a stop and back up with the music (backdrop.js). The layer starts showing only once
		  // the cover is drawn on it.
		  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

		  // ------------------------------------------------------------------ skipping songs; the player unfolded from the capsule
		  // Songs changed from here slide the way they went (scrolled up / the previous-song button: back); any other change
		  // goes forward. island.js is not built into the plugin for now (build.mjs); everything here runs without it.
		  let skip = { dir: 1, at: 0 };
		  const skipDir = () => (Date.now() - skip.at < 8000 ? skip.dir : 1);
		  function skipSong(d) { skip = { dir: d, at: Date.now() }; command(d > 0 ? 'next' : 'prev'); }
		  // The wheel on the capsule (or the island's cover): one song per notch, at most one every 450 ms (a trackpad's run of
		  // small deltas counts once). Returns the way it went, or 0 when it did nothing.
		  let wheelAt = 0;
		  function wheelSkip(e) {
		    const now = performance.now(), dy = e.deltaY || e.deltaX;
		    if (now - wheelAt < 450 || Math.abs(dy) < 4) return 0;
		    wheelAt = now;
		    const d = dy > 0 ? 1 : -1;
		    if (!media || (d > 0 ? media.next : media.prev) === false) return 0;
		    skipSong(d);
		    return d;
		  }
		  const island = typeof createIsland === 'function' ? createIsland({
		    t, command, reduced, toggle, dir: skipDir, wheelSkip,
		    media: () => media, cover: () => cover, lyrics: () => lyrics, position: () => position(),
		    skip: skipSong,
		    seek(ms) {   // answer the drag at once; the player's own report follows
		      if (!media) return;
		      ask(media.status, ms, 'pos');
		      command(`seek ${Math.round(ms)}`); kick();
		    },
		    lyricsWord: () => t(lyricsStatus === 'searching' || expect > Date.now() ? 'searchingLyrics' : 'noLyrics'),
		  }) : null;
		  const BG_MS = 1500, BG_TINT = 55;
		  let bg = null;   // { layer, view, cover, ready, want, p (0..1 shown), to, rate, raf, inMs }
		  const smooth = (x) => x * x * (3 - 2 * x);
		  function bgSet(b, p) {
		    b.p = p;
		    const e = smooth(p), html = document.documentElement;
		    b.layer.style.opacity = String(e);
		    if (p > 0) {
		      if (!html.hasAttribute('data-dshmu-bg')) { html.setAttribute('data-dshmu-bg', ''); dshmuCaption(); }
		      html.style.setProperty('--dshmu-tint', `${100 - (100 - BG_TINT) * e}%`);
		    } else {
		      if (html.hasAttribute('data-dshmu-bg')) { html.removeAttribute('data-dshmu-bg'); dshmuCaption(); }
		      html.style.removeProperty('--dshmu-tint');
		    }
		  }
		  function bgFade(b, to, ms) {
		    b.to = to; b.rate = reduced.matches ? Infinity : 1 / ms;
		    if (b.raf || b.p === to) return;
		    let last = performance.now();
		    const step = (now) => {
		      b.raf = 0;
		      const d = (now - last) * b.rate; last = now;
		      bgSet(b, b.to > b.p ? Math.min(b.to, b.p + d) : Math.max(b.to, b.p - d));
		      if (b.p !== b.to) b.raf = requestAnimationFrame(step);
		    };
		    b.raf = requestAnimationFrame(step);
		  }
		  function bgLayer() {
		    // the instance before this one (the plugin reloading) leaves its layer up for this one to go on with
		    const ghost = globalThis.__dshmuBg;
		    if (ghost) { delete globalThis.__dshmuBg; ghost.adopt(); }
		    let layer = ghost?.layer;
		    if (!layer?.isConnected) {
		      layer = el('dshmu-bg', null, 'div');
		      layer.setAttribute('aria-hidden', 'true');
		      el('', layer, 'canvas');
		      el('dshmu-veil', layer, 'div');
		      document.body.append(layer);
		    }
		    const b = { layer, view: createBackdrop(layer.querySelector('canvas'), { time: ghost?.time }), cover: null, ready: false, want: false, p: 0, to: 0, rate: 0, raf: 0 };
		    bgSet(b, ghost?.p ?? 0);
		    return b;
		  }
		  function background() {
		    if (lifetime.signal.aborted) return;   // stopped: the next instance owns the layer now
		    const html = document.documentElement;
		    const strength = settings.backdrop ?? 0.32;
		    html.style.setProperty('--dshmu-bg-strength', String(strength));
		    if (media && cover && strength > 0 && heard) {
		      bg ??= bgLayer();
		      const b = bg;
		      b.want = true;
		      b.view.setPlaying(media.status === 'Playing' && !reduced.matches);
		      if (b.cover !== cover) {
		        b.cover = cover;
		        b.view.setCover(cover, () => { b.ready = true; if (bg === b && b.want) bgFade(b, 1, b.inMs ?? BG_MS); });
		      } else if (b.ready) bgFade(b, 1, b.inMs ?? BG_MS);
		    } else if (bg?.want) {
		      bg.want = false;
		      bg.view.setPlaying(false);
		      bgFade(bg, 0, BG_MS);
		    }
		  }

		  // ------------------------------------------------------------------ frame loop, only while something shows a lyric
		  // (or the context line is still turning back into DSH's ring)
		  const carried = carryIn();
		  const ctxLine = createContextLine(reduced, { pct: carried?.ctxPct });
		  const glow = createGlow({
		    reduced, carried: carried?.glow, cover: () => cover, edgeOn: () => settings.edgeGlow !== false,
		    state: () => (!media ? 'none' : media.status === 'Playing' ? 'playing' : 'paused'),
		  });
		  let moving = false, lastFrame = 0;
		  function frame(now) {
		    raf = 0;
		    const dt = Math.min(50, lastFrame ? now - lastFrame : 0); lastFrame = now;
		    const hosts = [...indicators(), ...(pv.box ? pv.box.querySelectorAll('[data-dshmu-pv-running]') : [])].filter((e) => !embedded(e));
		    const on = playing();
		    const pos = on ? position() : 0, i = on ? lineAt(pos) : -1;
		    if (hosts.length) {
		      const l = on ? indicatorLine(pos, i) : null;
		      for (const host of hosts) paintIndicator(host, pos, l);
		      indKey = lineKey(l);
		    }
		    moving = false;
		    // the capsule's beat bars move while they can be seen: the music plays and the row shows its controls
		    let bars = false;
		    for (const s of strips) {
		      paintStrip(s, pos, i);
		      if (s._bars && s.dataset.play === 'playing' && !reduced.matches
		        && (s.dataset.mode !== 'lyric' || s.closest('[data-composer-dock]')?.matches(':hover, :focus-within'))) { s._bars.step(dt, true); bars = true; }
		    }
		    paintPreview();
		    if ((on && (hosts.length || strips.size)) || moving || bars || (pv.box && media?.status === 'Playing')) raf = requestAnimationFrame(frame);
		    else lastFrame = 0;
		  }
		  function kick() { if (!raf && !lifetime.signal.aborted) raf = requestAnimationFrame(frame); }   // a late timer after stop: nothing

		  // ------------------------------------------------------------------ the tail to the beat (tail.js, when built in)
		  const tail = typeof createTail === 'function'
		    ? createTail(() => settings.beat !== false && media?.status === 'Playing' && !reduced.matches, () => mood, carried?.tail ?? null)
		    : null;

		  // ------------------------------------------------------------------ carried over
		  // The plugin reloading (an update) hands its state to the next instance on the same page (globalThis), and DSH
		  // reloading its page hands it on through sessionStorage, so the next one starts out showing what this one showed:
		  // the lyric row and context line as they were, the background taken over as it is (on the same page) or quickly
		  // back (after a page reload), the tail's beat (same page only: its clock is the page's). The host's first report
		  // follows within a moment and puts anything stale right.
		  function carryIn() {
		    let c = globalThis.__dshmuCarry;
		    delete globalThis.__dshmuCarry;
		    if (!c) {
		      try { c = JSON.parse(sessionStorage.getItem(CARRY_KEY) ?? 'null'); sessionStorage.removeItem(CARRY_KEY); } catch { c = null; }
		      if (c) c = { ...c, reload: true, tail: null };
		    }
		    return c && Date.now() - c.at < CARRY_MS ? c : null;
		  }
		  function carryOut() {
		    return { at: Date.now(), media, cover, heard, lyrics, lyricsStatus, mood, settings, expect, indKey, song,
		      ctxPct: ctxLine.pct(), tail: tail?.save?.() ?? null, bg: !!bg && bg.p > 0, glow: glow.save() };
		  }
		  const onPageHide = () => { try { sessionStorage.setItem(CARRY_KEY, JSON.stringify({ ...carryOut(), tail: null })); } catch { } };

		  // ------------------------------------------------------------------ lifetime
		  const style = document.createElement('style');
		  style.dataset.plugin = 'dsh-whale-music';
		  style.textContent = CSS;
		  document.head.append(style);
		  if (carried) {
		    media = carried.media ?? undefined; cover = carried.cover ?? null; heard = !!carried.heard; song = carried.song ?? null;
		    lyrics = carried.lyrics ?? null; lyricsStatus = carried.lyricsStatus ?? null; mood = carried.mood ?? null;
		    settings = carried.settings ?? {}; expect = carried.expect ?? 0; indKey = carried.indKey ?? null;
		    syncRow(); rowSince = -Infinity;   // what the row shows now is what it showed before: no entrance
		    background();
		    if (bg && carried.reload) bg.inMs = 400;
		  }
		  addEventListener('pagehide', onPageHide);
		  let queued = false;
		  const observer = new MutationObserver(() => {
		    if (queued) return;
		    queued = true;
		    queueMicrotask(() => { queued = false; checkBusy(); });
		  });
		  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
		  document.addEventListener('input', onInput, true);
		  document.addEventListener('dsh-whale-music/ownership', onWhaleOwnership);
		  checkBusy();
		  void watch();

		  const stop = () => {
		    globalThis.__dshmuCarry = carryOut();
		    lifetime.abort();
		    observer.disconnect();
		    removeEventListener('pagehide', onPageHide);
		    document.removeEventListener('input', onInput, true);
		    document.removeEventListener('dsh-whale-music/ownership', onWhaleOwnership);
		    clearInterval(typingTimer);
		    clearTimeout(gone);
		    clearTimeout(wantTimer);
		    cancelAnimationFrame(raf); raf = 0;
		    document.querySelectorAll('.dshmu-ts').forEach((e) => e.remove());
		    document.querySelectorAll('.dshmu-on').forEach((e) => e.classList.remove('dshmu-on'));
		    for (const s of strips) { delete s.dataset.mode; s.replaceChildren(); }
		    clearInterval(snapTimer);
		    ctxLine.dispose();
		    island?.dispose();
		    glow.dispose();
		    tail?.dispose();
		    const html = document.documentElement;
		    const clear = () => { style.remove(); html.removeAttribute('data-dshmu-bg'); html.style.removeProperty('--dshmu-tint'); html.style.removeProperty('--dshmu-bg-strength'); dshmuCaption(); };
		    const b = bg;
		    bg = null;
		    if (!b) { clear(); return; }
		    b.view.dispose();
		    cancelAnimationFrame(b.raf); b.raf = 0;
		    if (b.p <= 0) { b.layer.remove(); clear(); return; }
		    // Leave the background (and the styles it needs) up for the next instance to take over. If none does within a
		    // moment (the plugin was turned off), fade it out and put the window back as it was.
		    let timer = 0;
		    const ghost = { layer: b.layer, time: b.view.time(), p: b.p, adopt() { clearTimeout(timer); cancelAnimationFrame(b.raf); style.remove(); } };
		    timer = setTimeout(() => {
		      if (globalThis.__dshmuBg === ghost) delete globalThis.__dshmuBg;
		      bgFade(b, 0, BG_MS);
		      timer = setTimeout(() => { cancelAnimationFrame(b.raf); b.layer.remove(); clear(); }, BG_MS + 100);
		    }, 2500);
		    globalThis.__dshmuBg = ghost;
		  };
		  return { stop, Strip, Settings, onBeat: (f) => { beatListeners.add(f); return () => beatListeners.delete(f); } };
		}

		async function apply(ctx) {
		  const unmount = await ctx.remote.$mount(MUSIC_REMOTE);
		  ctx.effect(() => ctx.locale.register('dshMusic', LOCALE));
		  const t = ctx.locale.bind('dshMusic');
		  const ui = ctx.inject(['remote.dshMusic', 'slots'], (child) => {
		    const music = createMusic(child.remote, t);
		    child.effect(() => music.stop, 'dsh-music: lyrics');
		    child.slots.inject('conversation.composer.dock', () => child.slots.register(
		      { name: 'conversation.composer.dock', id: 'dsh-whale-music', order: -1 }, music.Strip));
		    child.slots.inject('plugins.bundle.config', () => child.slots.register(
		      { name: 'plugins.bundle.config', key: 'dsh-whale-music' }, music.Settings));
		  });
		  try { await ui; } catch (error) { await ui.dispose?.(); await unmount(); throw error; }
		  return async () => { await ui.dispose?.(); await unmount(); };
		}

		exports.apply = apply;
		exports.inject = ['remote', 'slots', 'locale'];

		return module.exports;
	}
});
