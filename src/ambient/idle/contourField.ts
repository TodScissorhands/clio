/**
 * Motion v1 living contours, frame-paced (idle screen). Heavy work and drawing are separate:
 * - the field (domain-warped fBm plus drifting vortex centres) is computed at low resolution
 *   (one node per CELL_CSS) a few times a second into keyframe textures;
 * - every display frame blends the two keyframes around the current time (smooth B-spline
 *   sampling) and extracts crisp, antialiased isolines at full device resolution. The slow
 *   creep of the levels is applied per frame, so lines move continuously.
 * Keyframes are float textures with linear filtering where available; otherwise the value is
 * packed into 16 bits of an RGBA8 texture and filtered by hand (bilinear).
 *
 * The field lives in scene coordinates (CSS px from the canvas's top-left corner), so a larger
 * or smaller canvas shows more or less of the same picture; the vortex centres are placed over
 * a fixed scene area given at creation.
 *
 * Field after Inigo Quilez, "Domain warping" (https://iquilezles.org/articles/warp/) and The
 * Book of Shaders, "Fractal Brownian Motion". B-spline sampling with four bilinear fetches after
 * GPU Gems 2, chapter 20 (Sigg and Hadwiger, "Fast Third-Order Texture Filtering").
 *
 * 2D simplex noise: "webgl-noise" by Ian McEwan and Ashima Arts
 * (https://github.com/ashima/webgl-noise, src/noise2D.glsl), MIT License,
 * Copyright (C) 2011 Ashima Arts, Copyright (C) 2011-2016 Stefan Gustavson.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this
 * software and associated documentation files (the "Software"), to deal in the Software
 * without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
 * to whom the Software is furnished to do so, subject to the following conditions: The above
 * copyright notice and this permission notice shall be included in all copies or substantial
 * portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 */
import type { Rng } from "../core/rng";

export interface ContourParams {
  /** Contour levels per unit of field value (higher: denser lines). */
  density: number;
  /** Line width, CSS px. */
  width: number;
  /** Loops per six minutes (0 holds the field still). */
  drift: number;
}

type Rgb = [number, number, number];
export interface ContourColours {
  background: Rgb;
  /** Background shade at the field's highs (a soft lift of the background). */
  shade: Rgb;
  /** Five ramp samples, low to high. */
  ramp: Rgb[];
  spots: { rgb: Rgb; weight: number }[];
  glow: boolean;
}

const CENTRES = 4;
/** CSS px per noise unit: the size of the large swirls. */
const SCALE_CSS = 640;
/** Contour levels that creep outwards per loop (an integer keeps the loop seamless). */
const LEVEL_CREEP = 18;
/** The creep wraps after this many levels, so line identities (spot colours) survive the wrap. */
const CREEP_WRAP = LEVEL_CREEP * 4;
/** Field node spacing (CSS px) and the keyframe spacing (seconds of art time). */
export const CELL_CSS = 6;
export const KEY_SECONDS = 0.25;
/** Nodes beyond each edge, for the B-spline footprint. */
const MARGIN = 2;

const noiseGlsl = `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
const mat2 ROT = mat2(0.8, 0.6, -0.6, 0.8);
float fbm(vec2 p) {
  float s = 0.0, a = 0.7;
  for (int i = 0; i < 3; i++) { s += a * snoise(p); p = ROT * p * 2.03 + 17.1; a *= 0.2; }
  return s;
}`;

const quadVert = `attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

/** Keyframe pass: one fragment per field node; scene position from the node index. */
const fieldFrag = (packed: boolean) => `precision highp float;
uniform float u_cell;
uniform float u_scale;
uniform vec2 u_offset;
uniform vec2 u_loopA;
uniform vec2 u_loopB;
uniform vec2 u_loopC;
uniform vec4 u_centre[${CENTRES}];
uniform float u_twist[${CENTRES}];
${noiseGlsl}
void main() {
  // Node (i, j) sits at scene (i - MARGIN, j - MARGIN) × cell; scene y runs down, noise y up.
  vec2 s = (gl_FragCoord.xy - 0.5 - ${MARGIN.toFixed(1)}) * u_cell;
  vec2 p = vec2(s.x, -s.y) / u_scale + u_offset;
  float bumps = 0.0;
  for (int i = 0; i < ${CENTRES}; i++) {
    vec4 c = u_centre[i];
    vec2 d = p - c.xy;
    float g = exp(-dot(d, d) / (c.w * c.w));
    float a = u_twist[i] * g;
    float ca = cos(a), sa = sin(a);
    p = c.xy + vec2(ca * d.x - sa * d.y, sa * d.x + ca * d.y);
    bumps += c.z * g;
  }
  vec2 q = vec2(fbm(p + u_loopA), fbm(p + vec2(5.2, 1.3) + u_loopB));
  float f = fbm(p + 0.6 * q + u_loopC) + bumps;
  ${packed
    ? `float x = clamp((f + 2.0) / 4.0, 0.0, 1.0) * 65535.0;
  float hi = floor(x / 256.0);
  gl_FragColor = vec4(hi / 255.0, (x - hi * 256.0) / 255.0, 0.0, 1.0);`
    : "gl_FragColor = vec4(f, 0.0, 0.0, 1.0);"}
}`;

/** Line pass: blend two keyframes, then isolines at full resolution. */
const linesFrag = (packed: boolean) => `#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform sampler2D u_keyA;
uniform sampler2D u_keyB;
uniform float u_mix;
uniform vec2 u_texSize;
uniform float u_cell;
uniform float u_ppc;
uniform float u_bufH;
uniform float u_density;
uniform float u_creep;
uniform float u_width; // device px
uniform vec3 u_bg;
uniform vec3 u_shade;
uniform vec3 u_ramp[5];
uniform vec3 u_spot[2];
uniform vec2 u_spotCut;
uniform float u_glow;

// hash11, "Hash without Sine", Copyright (c) 2014 David Hoskins, MIT
float hash11(float p) {
  p = fract(p * .1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
${packed
  ? `float tap(sampler2D t, vec2 node) {
  vec4 c = texture2D(t, (node + 0.5) / u_texSize);
  return (c.r * 255.0 * 256.0 + c.g * 255.0) / 65535.0 * 4.0 - 2.0;
}
// Bilinear by hand (packed values cannot be filtered by the hardware).
float field(sampler2D t, vec2 c) {
  vec2 st = c - 0.5;
  vec2 i = floor(st);
  vec2 f = st - i;
  return mix(mix(tap(t, i), tap(t, i + vec2(1.0, 0.0)), f.x), mix(tap(t, i + vec2(0.0, 1.0)), tap(t, i + 1.0), f.x), f.y);
}`
  : `// Cubic B-spline from four bilinear fetches.
float field(sampler2D t, vec2 c) {
  vec2 st = c - 0.5;
  vec2 i = floor(st);
  vec2 f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 1.0 + w1 / g0 + 0.5) / u_texSize;
  vec2 h1 = (i + 1.0 + w3 / g1 + 0.5) / u_texSize;
  return g0.y * (g0.x * texture2D(t, h0).r + g1.x * texture2D(t, vec2(h1.x, h0.y)).r)
       + g1.y * (g0.x * texture2D(t, vec2(h0.x, h1.y)).r + g1.x * texture2D(t, h1).r);
}`}

void main() {
  vec2 s = vec2(gl_FragCoord.x, u_bufH - gl_FragCoord.y) / u_ppc; // scene CSS px, y down
  vec2 c = s / u_cell + ${MARGIN.toFixed(1)} + 0.5;                 // node coordinates
  float f = mix(field(u_keyA, c), field(u_keyB, c), u_mix);
  float v = f * u_density + u_creep;
  float dv = max(fwidth(v), 1e-5);
  float px = abs(fract(v + 0.5) - 0.5) / dv; // device px from the nearest line's centre
  float hw = 0.5 * u_width;
  float cov = clamp(hw + 0.5 - px, 0.0, 1.0) * min(1.0, u_width);
  // Where lines would crowd closer than ~4 px, keep every 2nd, 4th, ... line (index contours).
  float lod = log2(max(dv * 4.0, 1.0));
  float l0 = floor(lod);
  float keep = exp2(l0);
  float n = floor(v + 0.5);
  float keepA = 1.0 - step(0.5, mod(n, keep));
  float keepB = 1.0 - step(0.5, mod(n, keep * 2.0));
  float kept = mix(keepA, keepB, smoothstep(0.0, 1.0, lod - l0));
  cov *= kept;
  float rt = clamp(0.5 + 0.45 * f, 0.0, 1.0) * 4.0;
  vec3 ink = mix(u_ramp[0], u_ramp[1], clamp(rt, 0.0, 1.0));
  ink = mix(ink, u_ramp[2], clamp(rt - 1.0, 0.0, 1.0));
  ink = mix(ink, u_ramp[3], clamp(rt - 2.0, 0.0, 1.0));
  ink = mix(ink, u_ramp[4], clamp(rt - 3.0, 0.0, 1.0));
  float pick = hash11(mod(n, ${CREEP_WRAP}.0) + 0.5);
  ink = pick < u_spotCut.x ? u_spot[0] : pick < u_spotCut.y ? u_spot[1] : ink;
  vec3 bg = mix(u_bg, u_shade, smoothstep(-0.7, 0.9, f));
  float halo = u_glow * 0.14 * exp(-px * px / (6.0 * hw * hw + 3.0)) * kept;
  gl_FragColor = vec4(mix(bg, ink, max(cov, halo)), 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
  return shader;
}

function link(gl: WebGLRenderingContext, frag: string): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, quadVert));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
  return program;
}

/** Float keyframes where they can be rendered to and filtered linearly; packed RGBA8 otherwise. */
function keyFormat(gl: WebGLRenderingContext): { type: number; packed: boolean; label: string } {
  const tryType = (type: number, label: string) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, type, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(t);
    return ok ? { type, packed: false, label } : null;
  };
  if (gl.getExtension("OES_texture_float") && gl.getExtension("OES_texture_float_linear")) {
    gl.getExtension("WEBGL_color_buffer_float");
    const f = tryType(gl.FLOAT, "float");
    if (f) return f;
  }
  const half = gl.getExtension("OES_texture_half_float");
  if (half && gl.getExtension("OES_texture_half_float_linear")) {
    gl.getExtension("EXT_color_buffer_half_float");
    const h = tryType(half.HALF_FLOAT_OES, "half-float");
    if (h) return h;
  }
  return { type: gl.UNSIGNED_BYTE, packed: true, label: "rgba8-packed" };
}

export interface ContourField {
  /** Draws the field at art time `t` (seconds) over the whole drawing buffer. */
  draw(t: number): void;
  /** The canvas (drawing buffer) changed size: keyframes are recomputed for it on the next draw. */
  resized(): void;
  setColours(colours: ContourColours): void;
  dispose(): void;
  info(): Record<string, unknown>;
}

/**
 * Sets up the frame-paced contours on `gl` (throws if the shaders cannot run there).
 * `sceneWidth` and `sceneHeight` (CSS px) set where the vortex centres are placed.
 */
export function createContourField(gl: WebGLRenderingContext, rng: Rng, params: ContourParams, ppc: number, colours: ContourColours, sceneWidth: number, sceneHeight: number): ContourField {
  if (!gl.getExtension("OES_standard_derivatives")) throw new Error("OES_standard_derivatives unavailable");
  const format = keyFormat(gl);
  const fieldProgram = link(gl, fieldFrag(format.packed));
  const linesProgram = link(gl, linesFrag(format.packed));
  const uf = (name: string) => gl.getUniformLocation(fieldProgram, name);
  const ul = (name: string) => gl.getUniformLocation(linesProgram, name);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const framebuffer = gl.createFramebuffer();

  // Seeded layout: centres spread over the scene area (noise units, y up from the top edge, so
  // y decreases downwards), each on its own closed path. Same draws as the lab's contours.
  const wU = sceneWidth / SCALE_CSS, hU = sceneHeight / SCALE_CSS;
  const offset: [number, number] = [rng() * 100, rng() * 100];
  const centres = Array.from({ length: CENTRES }, (_, i) => ({
    x: offset[0] + wU * ((i + 0.25 + rng() * 0.5) / CENTRES),
    y: offset[1] - hU * (0.2 + rng() * 0.6),
    ax: 0.25 + rng() * 0.35, ay: 0.2 + rng() * 0.3,
    kx: 1 + Math.floor(rng() * 2), ky: 1 + Math.floor(rng() * 2),
    px: rng() * Math.PI * 2, py: rng() * Math.PI * 2,
    height: (rng() < 0.5 ? -1 : 1) * (0.3 + rng() * 0.25),
    radius: 0.22 + rng() * 0.18,
    twist: (rng() < 0.5 ? -1 : 1) * (0.5 + rng() * 0.9),
    phase: rng() * Math.PI * 2,
  }));
  const centreData = new Float32Array(CENTRES * 4);
  const twistData = new Float32Array(CENTRES);

  gl.useProgram(fieldProgram);
  gl.uniform1f(uf("u_cell"), CELL_CSS);
  gl.uniform1f(uf("u_scale"), SCALE_CSS);
  gl.uniform2f(uf("u_offset"), offset[0], offset[1]);
  const fl = { a: uf("u_loopA"), b: uf("u_loopB"), c: uf("u_loopC"), centre: uf("u_centre"), twist: uf("u_twist") };

  gl.useProgram(linesProgram);
  gl.uniform1i(ul("u_keyA"), 0);
  gl.uniform1i(ul("u_keyB"), 1);
  gl.uniform1f(ul("u_cell"), CELL_CSS);
  gl.uniform1f(ul("u_ppc"), ppc);
  gl.uniform1f(ul("u_density"), params.density);
  gl.uniform1f(ul("u_width"), Math.max(0.3, params.width * ppc));
  const ll = { mix: ul("u_mix"), texSize: ul("u_texSize"), bufH: ul("u_bufH"), creep: ul("u_creep") };
  const applyColours = (c: ContourColours) => {
    gl.useProgram(linesProgram);
    gl.uniform3fv(ul("u_bg"), c.background);
    gl.uniform3fv(ul("u_shade"), c.shade);
    gl.uniform3fv(ul("u_ramp[0]"), c.ramp.flat());
    const spots = [0, 1].map((i) => c.spots[i] ?? { rgb: [0, 0, 0] as Rgb, weight: 0 });
    gl.uniform3fv(ul("u_spot[0]"), [...spots[0].rgb, ...spots[1].rgb]);
    gl.uniform2f(ul("u_spotCut"), spots[0].weight, spots[0].weight + spots[1].weight);
    gl.uniform1f(ul("u_glow"), c.glow ? 1 : 0);
  };
  applyColours(colours);

  // Keyframe ring: three textures, each holding the field at key index `key` (−1: empty).
  let cols = 0, rows = 0;
  const keys: { texture: WebGLTexture; key: number }[] = [];
  let keysComputed = 0;
  const allocate = () => {
    for (const k of keys) gl.deleteTexture(k.texture);
    keys.length = 0;
    cols = Math.ceil(gl.drawingBufferWidth / ppc / CELL_CSS) + 2 * MARGIN + 1;
    rows = Math.ceil(gl.drawingBufferHeight / ppc / CELL_CSS) + 2 * MARGIN + 1;
    const filter = format.packed ? gl.NEAREST : gl.LINEAR;
    for (let i = 0; i < 3; i++) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, format.type, null);
      keys.push({ texture, key: -1 });
    }
  };
  let stale = true;

  const bindQuad = (program: WebGLProgram) => {
    const aPos = gl.getAttribLocation(program, "a_pos");
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  };

  /** Render the field at key index `k` into a free slot. */
  const computeKey = (k: number, keep: number[]) => {
    const slot = keys.find((s) => s.key === k) ?? keys.find((s) => !keep.includes(s.key))!;
    if (slot.key === k) return slot;
    const t = k * KEY_SECONDS;
    const th = (Math.PI * 2 * t * params.drift) / 360; // loop angle
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, slot.texture, 0);
    gl.viewport(0, 0, cols, rows);
    gl.useProgram(fieldProgram);
    gl.uniform2f(fl.a, 0.5 * Math.cos(th), 0.5 * Math.sin(th));
    gl.uniform2f(fl.b, 0.4 * Math.cos(2 * th + 1), -0.4 * Math.sin(2 * th + 1));
    gl.uniform2f(fl.c, 0.3 * Math.sin(th + 2), 0.3 * Math.cos(th + 2));
    centres.forEach((c, i) => {
      const breathe = 0.75 + 0.25 * Math.sin(3 * th + c.phase);
      centreData.set([c.x + c.ax * Math.sin(c.kx * th + c.px), c.y + c.ay * Math.cos(c.ky * th + c.py), c.height * breathe, c.radius * (0.9 + 0.1 * Math.cos(2 * th + c.phase))], i * 4);
      twistData[i] = c.twist * (0.7 + 0.3 * Math.sin(2 * th + c.phase + 1));
    });
    gl.uniform4fv(fl.centre, centreData);
    gl.uniform1fv(fl.twist, twistData);
    bindQuad(fieldProgram);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    slot.key = k;
    keysComputed++;
    return slot;
  };

  return {
    draw(t) {
      if (stale) { allocate(); stale = false; }
      const k = Math.floor(t / KEY_SECONDS);
      const a = computeKey(k, [k, k + 1]);
      const b = computeKey(k + 1, [k, k + 1]);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(linesProgram);
      gl.uniform1f(ll.mix, t / KEY_SECONDS - k);
      gl.uniform2f(ll.texSize, cols, rows);
      gl.uniform1f(ll.bufH, gl.drawingBufferHeight);
      const th = (Math.PI * 2 * t * params.drift) / 360;
      gl.uniform1f(ll.creep, ((LEVEL_CREEP * th) / (Math.PI * 2)) % CREEP_WRAP);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a.texture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, b.texture);
      bindQuad(linesProgram);
      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      // Prepare the next keyframe ahead, in this frame, so no frame computes two.
      if (!keys.some((s) => s.key === k + 2)) computeKey(k + 2, [k, k + 1, k + 2]);
    },
    resized() {
      stale = true;
    },
    setColours: applyColours,
    dispose() {
      for (const k of keys) gl.deleteTexture(k.texture);
      gl.deleteFramebuffer(framebuffer);
    },
    info: () => ({ keyFormat: format.label, fieldNodes: `${cols}x${rows}`, keysComputed }),
  };
}
