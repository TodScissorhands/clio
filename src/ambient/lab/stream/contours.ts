/**
 * Lab only: "living contours", a mode of the moving-lines engine (the idle screen has its own,
 * frame-paced version in idle/contourField.ts). One full-screen fragment shader draws the
 * isolines of a slowly evolving scalar field:
 * - domain-warped fBm, after Inigo Quilez, "Domain warping"
 *   (https://iquilezles.org/articles/warp/) and The Book of Shaders, "Fractal Brownian Motion";
 * - plus a few drifting vortex centres, each a Gaussian bump (concentric loops) with a twist
 *   of the coordinates around it (the lines bend and spiral around the centre).
 * Time moves the warp along circles in noise space and the centres along closed paths, so
 * the motion loops exactly (period 360 s / drift); the contour levels also creep, so rings
 * are slowly born at the peaks and widen outwards.
 * Colours come from the shared theme (core/themes.ts): the ink ramp follows the field's height
 * and a share of the lines, chosen by level, take the theme's spot colours.
 * The field lives in scene coordinates (CSS px from the canvas's top-left corner), not in
 * screen fractions: a larger or smaller canvas shows more or less of the same picture, so the
 * idle screen can resize without a rebuild. The vortex centres are placed over a fixed scene
 * area given at creation.
 * Lines are antialiased with fwidth (OES_standard_derivatives); where they would crowd
 * closer than a few pixels they fade to their average tone instead of aliasing.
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
import type { Rng } from "../../core/rng";

export interface ContourParams {
  /** Contour levels per unit of field value (higher: denser lines). */
  density: number;
  /** Line width, CSS px. */
  width: number;
  /** Loops per six minutes (0 holds the field still). */
  drift: number;
}

const CENTRES = 4;
/** CSS px per noise unit: the size of the large swirls. */
const SCALE_CSS = 640;
/** Contour levels that creep outwards per loop (an integer keeps the loop seamless). */
const LEVEL_CREEP = 18;
/** The creep wraps after this many levels (a multiple of LEVEL_CREEP), so line identities (spot colours) survive the wrap. */
const CREEP_WRAP = LEVEL_CREEP * 4;
/** Sheen band sweeps per loop (an integer keeps the loop seamless): one about every minute at the default drift. */
const SHEEN_SWEEPS = 6;

type Rgb = [number, number, number];
export interface ContourColours {
  background: Rgb;
  sheen: Rgb;
  /** Five ramp samples, low to high. */
  ramp: Rgb[];
  spots: { rgb: Rgb; weight: number }[];
  glow: boolean;
  /** Full ramp (256 × 1 RGBA, light to dark) to use instead of the stops; null keeps the stops. */
  lut: Uint8Array | null;
}

const vert = `attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const frag = `#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform float u_ppc;
uniform float u_bufH;     // drawing-buffer height (device px): scene y runs down from the top edge
uniform float u_scale;
uniform vec2 u_offset;
uniform vec2 u_loopA;
uniform vec2 u_loopB;
uniform vec2 u_loopC;
uniform vec4 u_centre[${CENTRES}]; // xy position, z bump height, w radius (noise units)
uniform float u_twist[${CENTRES}];
uniform float u_density;
uniform float u_creep;
uniform float u_width; // device px
uniform vec3 u_bg;
uniform vec3 u_sheen;   // background shade at the field's highs (a soft metal sheen)
uniform vec3 u_ramp[5];   // ink ramp, low to high field (sampled in OKLCH)
uniform vec3 u_spot[2];   // spot colours for a share of the lines
uniform vec2 u_spotCut;   // cumulative shares of the spot colours
uniform float u_glow;     // 1: a faint halo around each line (light-on-dark themes)
uniform sampler2D u_lut;  // full metal ramp, light (0) to dark (1)
uniform float u_full;     // 1: colours from the full ramp, with a slow sheen band
uniform vec2 u_sheenDir;  // sheen band direction (noise units)
uniform float u_sheenPhase;

// hash11, "Hash without Sine", Copyright (c) 2014 David Hoskins, MIT
float hash11(float p) {
  p = fract(p * .1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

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
}

void main() {
  // Scene position (CSS px, origin top-left, y down) to noise space (y up, as before).
  vec2 w = vec2(gl_FragCoord.x, u_bufH - gl_FragCoord.y) / u_ppc;
  vec2 sp = vec2(w.x, -w.y) / u_scale;
  vec2 p = sp + u_offset;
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
  float v = f * u_density + u_creep;
  float dv = max(fwidth(v), 1e-5);
  float px = abs(fract(v + 0.5) - 0.5) / dv; // device px from the nearest line's centre
  float hw = 0.5 * u_width;
  float cov = clamp(hw + 0.5 - px, 0.0, 1.0) * min(1.0, u_width);
  // Where lines would crowd closer than ~4 px, keep every 2nd, 4th, ... line (as index contours
  // on a map), blending between steps, so steep areas stay lines instead of a solid tone.
  float lod = log2(max(dv * 4.0, 1.0));
  float l0 = floor(lod);
  float keep = exp2(l0);
  float n = floor(v + 0.5);
  float keepA = 1.0 - step(0.5, mod(n, keep));
  float keepB = 1.0 - step(0.5, mod(n, keep * 2.0));
  cov *= mix(keepA, keepB, smoothstep(0.0, 1.0, lod - l0));
  // Ink: the ramp by field height; some lines (by level index) take a spot colour instead.
  float rt = clamp(0.5 + 0.45 * f, 0.0, 1.0) * 4.0;
  vec3 ink = mix(u_ramp[0], u_ramp[1], clamp(rt, 0.0, 1.0));
  ink = mix(ink, u_ramp[2], clamp(rt - 1.0, 0.0, 1.0));
  ink = mix(ink, u_ramp[3], clamp(rt - 2.0, 0.0, 1.0));
  ink = mix(ink, u_ramp[4], clamp(rt - 3.0, 0.0, 1.0));
  float pick = hash11(mod(n, ${CREEP_WRAP}.0) + 0.5);
  vec3 bg = mix(u_bg, u_sheen, smoothstep(-0.7, 0.9, f));
  if (u_full > 0.5) {
    // Full ramp: lines climb the metal's shades with the field's height, and a broad soft band
    // of light sweeps slowly across, as over brushed metal. The background stays at the dark end.
    float h = clamp(0.5 + 0.45 * f, 0.0, 1.0);
    float band = 0.5 + 0.5 * sin(dot(sp, u_sheenDir) - u_sheenPhase);
    band = band * band * band;
    ink = texture2D(u_lut, vec2(0.84 - 0.28 * h - 0.26 * band, 0.5)).rgb;
    bg = mix(u_bg, texture2D(u_lut, vec2(0.93, 0.5)).rgb, 0.25 * h + 0.5 * band);
    if (pick < u_spotCut.y) ink = texture2D(u_lut, vec2(0.3 - 0.1 * band, 0.5)).rgb; // rare glint lines
  } else {
    ink = pick < u_spotCut.x ? u_spot[0] : pick < u_spotCut.y ? u_spot[1] : ink;
  }
  float halo = u_glow * 0.14 * exp(-px * px / (6.0 * hw * hw + 3.0)) * mix(keepA, keepB, smoothstep(0.0, 1.0, lod - l0));
  gl_FragColor = vec4(mix(bg, ink, max(cov, halo)), 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
  return shader;
}

export interface ContourRenderer {
  /** Draws the field at stage time `t` (seconds) over the whole drawing buffer. */
  draw(t: number): void;
  /** Replaces the colours (theme, full ramp) in place; the field and its motion are unchanged. */
  setColours(colours: ContourColours): void;
}

/**
 * Sets up the contour program on `gl` (throws if the shader cannot run there). `sceneWidth` and
 * `sceneHeight` (CSS px) set where the vortex centres are placed; they do not limit the picture.
 */
export function createContours(gl: WebGLRenderingContext, rng: Rng, params: ContourParams, ppc: number, colours: ContourColours, sceneWidth: number, sceneHeight: number): ContourRenderer {
  if (!gl.getExtension("OES_standard_derivatives")) throw new Error("OES_standard_derivatives unavailable");
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
  const u = (name: string) => gl.getUniformLocation(program, name);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, "a_pos");

  // Seeded layout: centres spread over the scene area (noise units, y up from the top edge, so
  // y decreases downwards), each on its own closed path.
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

  gl.useProgram(program);
  gl.uniform1f(u("u_ppc"), ppc);
  gl.uniform1f(u("u_scale"), SCALE_CSS);
  gl.uniform2f(u("u_offset"), offset[0], offset[1]);
  gl.uniform1f(u("u_density"), params.density);
  gl.uniform1f(u("u_width"), Math.max(0.3, params.width * ppc));
  const lutTexture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, lutTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform1i(u("u_lut"), 0);
  const applyColours = (c: ContourColours) => {
    gl.useProgram(program);
    gl.uniform3fv(u("u_bg"), c.background);
    gl.uniform3fv(u("u_sheen"), c.sheen);
    gl.uniform3fv(u("u_ramp[0]"), c.ramp.flat());
    const spots = [0, 1].map((i) => c.spots[i] ?? { rgb: [0, 0, 0] as Rgb, weight: 0 });
    gl.uniform3fv(u("u_spot[0]"), [...spots[0].rgb, ...spots[1].rgb]);
    gl.uniform2f(u("u_spotCut"), spots[0].weight, spots[0].weight + spots[1].weight);
    gl.uniform1f(u("u_glow"), c.glow ? 1 : 0);
    gl.uniform1f(u("u_full"), c.lut ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lutTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, c.lut ? 256 : 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, c.lut ?? new Uint8Array([0, 0, 0, 255]));
  };
  applyColours(colours);
  const sheenAngle = rng() * Math.PI * 2;
  gl.uniform2f(u("u_sheenDir"), 0.9 * Math.cos(sheenAngle), 0.9 * Math.sin(sheenAngle));
  const loc = { bufH: u("u_bufH"), a: u("u_loopA"), b: u("u_loopB"), c: u("u_loopC"), centre: u("u_centre"), twist: u("u_twist"), creep: u("u_creep"), sheenPhase: u("u_sheenPhase") };

  return {
    setColours: applyColours,
    draw(t) {
      const th = (Math.PI * 2 * t * params.drift) / 360; // loop angle
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(program);
      gl.uniform1f(loc.bufH, gl.drawingBufferHeight);
      gl.uniform2f(loc.a, 0.5 * Math.cos(th), 0.5 * Math.sin(th));
      gl.uniform2f(loc.b, 0.4 * Math.cos(2 * th + 1), -0.4 * Math.sin(2 * th + 1));
      gl.uniform2f(loc.c, 0.3 * Math.sin(th + 2), 0.3 * Math.cos(th + 2));
      centres.forEach((c, i) => {
        // Bumps breathe (height) and the twists slowly tighten and relax.
        const breathe = 0.75 + 0.25 * Math.sin(3 * th + c.phase);
        centreData.set([c.x + c.ax * Math.sin(c.kx * th + c.px), c.y + c.ay * Math.cos(c.ky * th + c.py), c.height * breathe, c.radius * (0.9 + 0.1 * Math.cos(2 * th + c.phase))], i * 4);
        twistData[i] = c.twist * (0.7 + 0.3 * Math.sin(2 * th + c.phase + 1));
      });
      gl.uniform4fv(loc.centre, centreData);
      gl.uniform1fv(loc.twist, twistData);
      gl.uniform1f(loc.creep, ((LEVEL_CREEP * th) / (Math.PI * 2)) % CREEP_WRAP);
      gl.uniform1f(loc.sheenPhase, (SHEEN_SWEEPS * th) % (Math.PI * 2)); // whole sweeps per loop: seamless
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, lutTexture);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
  };
}
