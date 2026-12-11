/*
 * WebGL particle renderer, adapted from webgl-wind by Mapbox:
 * https://github.com/mapbox/webgl-wind — src/index.js, src/util.js, src/shaders/*.glsl
 *
 * ISC License
 *
 * Copyright (c) 2016, Mapbox
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose
 * with or without fee is hereby granted, provided that the above copyright notice
 * and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
 * FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 * OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 * THIS SOFTWARE.
 *
 * Changes for the Clio motion lab (lab only, not shipped):
 * - TypeScript, one module; shaders inlined as strings.
 * - The wind image is replaced by the lab's drifting noise flow field, uploaded each frame as a
 *   small RGBA8 texture (u, v in [-1, 1]); NEAREST filtering with texel-centre lookups so the
 *   shader's manual bilinear interpolation is exact.
 * - Screen space instead of a map: no EPSG:4326 distortion and no date-line wrap; particles
 *   that leave the screen are dropped to a random position.
 * - The speed colour ramp is replaced by ink coverage (alpha from speed); the screen textures
 *   hold coverage and a final pass mixes the theme background and ink, on an opaque canvas.
 * - Particles are drawn over the faded screen with blending, at a configurable point size.
 * - Fade opacity and speed are scaled by frame time; random numbers are seeded.
 * - Substeps: at the lab's ~20 updates/s a particle moves more than a pixel per frame, so each
 *   frame draws and advances the particles several times (points ≤ 0.75 px apart) after one fade.
 * - The particle-state samplers are declared highp: GLSL ES samplers default to lowp, and on
 *   Mesa radeonsi the decoded positions then stall at certain high-byte values (vertical seams).
 * - The draw shader decodes positions at highp (mediump may be 16-bit: ~1 px steps across
 *   1848 px, seen as short dashes).
 * - The sin-based rand() is replaced by hash12 from "Hash without Sine" by Dave Hoskins
 *   (https://www.shadertoy.com/view/4djSRW, MIT License, Copyright (c) 2014 David Hoskins):
 *   the original clustered respawn positions along straight lines (visible seams).
 * - Light-trail pulse (Motion v1 streaks): brightness cycles per particle along its path.
 * - Per-particle looks (Motion v1 streaks; lab presets): point size (hash of the particle index) with optional
 *   antialiased round points, per-particle colour from a weighted palette (screen textures hold
 *   premultiplied colour), and "dots" that stamp only every N-th step. With the defaults
 *   (one size, one colour, no antialiasing, every step) it draws as before.
 * - The full-screen passes run at highp: at mediump (16-bit on Mesa radeonsi) the texture
 *   coordinates of some columns round to the neighbouring pixel, so every fade shifted those
 *   columns sideways and trails smeared into short horizontal bars.
 * - The particle update pass uses an unmirrored quad, so a particle keeps its slot (upstream's
 *   shared, mirrored quad swaps particles between slots each update, which is invisible when
 *   all particles look alike but scrambles per-particle width, colour and dot phase).
 * - Higher default drop rate (particles live ~100 frames, as in earth), so they do not collect
 *   along the convergence lines of a noise field.
 */
import type { Rng } from "../core/rng";

// ---- util.js --------------------------------------------------------------------------------

type ProgramWrapper = { program: WebGLProgram } & Record<string, unknown>;

function createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);

  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
  }

  return shader;
}

function createProgram(gl: WebGLRenderingContext, vertexSource: string, fragmentSource: string): ProgramWrapper {
  const program = gl.createProgram()!;

  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);

  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "program link failed");
  }

  const wrapper: ProgramWrapper = { program };

  const numAttributes = gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES) as number;
  for (let i = 0; i < numAttributes; i++) {
    const attribute = gl.getActiveAttrib(program, i)!;
    wrapper[attribute.name] = gl.getAttribLocation(program, attribute.name);
  }
  const numUniforms = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < numUniforms; i++) {
    const uniform = gl.getActiveUniform(program, i)!;
    wrapper[uniform.name] = gl.getUniformLocation(program, uniform.name);
  }

  return wrapper;
}

function createTexture(gl: WebGLRenderingContext, filter: number, data: Uint8Array, width: number, height: number): WebGLTexture {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

function bindTexture(gl: WebGLRenderingContext, texture: WebGLTexture, unit: number) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
}

function createBuffer(gl: WebGLRenderingContext, data: Float32Array): WebGLBuffer {
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return buffer;
}

function bindAttribute(gl: WebGLRenderingContext, buffer: WebGLBuffer, attribute: number, numComponents: number) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(attribute);
  gl.vertexAttribPointer(attribute, numComponents, gl.FLOAT, false, 0, 0);
}

function bindFramebuffer(gl: WebGLRenderingContext, framebuffer: WebGLFramebuffer | null, texture?: WebGLTexture) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  if (texture) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  }
}

// ---- shaders --------------------------------------------------------------------------------

const drawVert = `precision highp float;

attribute float a_index;

uniform highp sampler2D u_particles;
uniform float u_particles_res;
uniform vec2 u_point_size; // min, max diameter (device px)
uniform float u_rim;       // 1: antialiased round points get a 1 px rim
uniform float u_dot_every; // 0: every step; N: stamp on one step in N (per-particle phase)
uniform float u_tick;
uniform float u_pulse;     // 0: steady; N: brightness pulses with a period of N steps
uniform float u_pulse_min; // lowest brightness of a pulse

varying vec2 v_particle_pos;
varying float v_size;
varying float v_pick;
varying float v_pulse;

// hash11, "Hash without Sine", Copyright (c) 2014 David Hoskins, MIT
float hash11(float p) {
    p = fract(p * .1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
}

void main() {
    vec4 color = texture2D(u_particles, vec2(
        fract(a_index / u_particles_res),
        floor(a_index / u_particles_res) / u_particles_res));

    // decode current particle position from the pixel's RGBA value
    v_particle_pos = vec2(
        color.r / 255.0 + color.b,
        color.g / 255.0 + color.a);

    float h1 = hash11(a_index + 0.5);
    float h2 = hash11(a_index * 1.37 + 7.1);
    v_pick = h2;
    // Light-trail look: each particle brightens and dims as it travels, so its trail reads dotted.
    v_pulse = u_pulse > 0.5 ? mix(u_pulse_min, 1.0, 0.5 + 0.5 * cos(6.2831853 * (u_tick / u_pulse + fract(h1 * 7.13 + h2 * 3.7)))) : 1.0;
    v_size = mix(u_point_size.x, u_point_size.y, h1 * h1); // skewed towards the thin end
    gl_PointSize = v_size + u_rim;

    float skip = 0.0;
    if (u_dot_every > 0.5) skip = step(0.5, mod(u_tick + floor(h2 * 997.0), u_dot_every));
    // Skipped particles are moved outside the clip volume (no discard in a vertex shader).
    gl_Position = mix(vec4(2.0 * v_particle_pos.x - 1.0, 1.0 - 2.0 * v_particle_pos.y, 0, 1), vec4(4.0, 4.0, 0.0, 1.0), skip);
}`;

// Coverage by speed instead of a colour ramp.
const drawFrag = `precision mediump float;

uniform sampler2D u_wind;
uniform vec2 u_wind_min;
uniform vec2 u_wind_max;
uniform vec2 u_wind_scale;
uniform vec2 u_wind_offset;
uniform float u_alpha;
uniform float u_aa;
uniform vec3 u_colors[4];
uniform vec3 u_weights; // cumulative thresholds for colours 0..2 (colour 3 takes the rest)

varying vec2 v_particle_pos;
varying float v_size;
varying float v_pick;
varying float v_pulse;

void main() {
    vec2 velocity = mix(u_wind_min, u_wind_max, texture2D(u_wind, u_wind_offset + v_particle_pos * u_wind_scale).rg);
    float speed_t = length(velocity) / length(u_wind_max);
    float cover = 1.0;
    if (u_aa > 0.5) {
        float r = length(gl_PointCoord - 0.5) * (v_size + 1.0);
        cover = clamp(v_size * 0.5 + 0.5 - r, 0.0, 1.0);
    }
    vec3 c = v_pick < u_weights.x ? u_colors[0] : v_pick < u_weights.y ? u_colors[1] : v_pick < u_weights.z ? u_colors[2] : u_colors[3];
    float a = u_alpha * (0.45 + 0.55 * clamp(speed_t * 1.4, 0.0, 1.0)) * cover * v_pulse;
    gl_FragColor = vec4(c * a, a); // premultiplied
}`;

const quadVert = `precision highp float;

attribute vec2 a_pos;

varying vec2 v_tex_pos;

void main() {
    v_tex_pos = a_pos;
    gl_Position = vec4(1.0 - 2.0 * a_pos, 0, 1);
}`;

// Particle state update: an unmirrored quad, so slot i is written from slot i.
const updateVert = `precision highp float;

attribute vec2 a_pos;

varying vec2 v_tex_pos;

void main() {
    v_tex_pos = a_pos;
    gl_Position = vec4(2.0 * a_pos - 1.0, 0, 1);
}`;

const screenFrag = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D u_screen;
uniform float u_opacity;

varying vec2 v_tex_pos;

void main() {
    vec4 color = texture2D(u_screen, 1.0 - v_tex_pos);
    // a hack to guarantee opacity fade out even with a value close to 1.0
    gl_FragColor = vec4(floor(255.0 * color * u_opacity) / 255.0);
}`;

// Final pass (lab): coverage to theme colours.
const presentFrag = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D u_screen;
uniform vec3 u_bg;

varying vec2 v_tex_pos;

void main() {
    vec4 c = texture2D(u_screen, 1.0 - v_tex_pos); // premultiplied
    gl_FragColor = vec4(u_bg * (1.0 - c.a) + c.rgb, 1.0);
}`;

const updateFrag = `precision highp float;

uniform highp sampler2D u_particles;
uniform sampler2D u_wind;
uniform vec2 u_wind_res;
uniform vec2 u_wind_min;
uniform vec2 u_wind_max;
uniform vec2 u_wind_scale;
uniform vec2 u_wind_offset;
uniform float u_rand_seed;
uniform vec2 u_speed;
uniform float u_drop_rate;
uniform float u_drop_rate_bump;

varying vec2 v_tex_pos;

// pseudo-random generator: hash12, "Hash without Sine", Copyright (c) 2014 David Hoskins, MIT
float rand(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * .1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// wind speed lookup; use manual bilinear filtering based on 4 adjacent pixels for smooth interpolation
vec2 lookup_wind(const vec2 uv) {
    vec2 px = 1.0 / u_wind_res;
    vec2 vc = (floor(uv * u_wind_res) + 0.5) * px;
    vec2 f = fract(uv * u_wind_res);
    vec2 tl = texture2D(u_wind, vc).rg;
    vec2 tr = texture2D(u_wind, vc + vec2(px.x, 0)).rg;
    vec2 bl = texture2D(u_wind, vc + vec2(0, px.y)).rg;
    vec2 br = texture2D(u_wind, vc + px).rg;
    return mix(mix(tl, tr, f.x), mix(bl, br, f.x), f.y);
}

void main() {
    vec4 color = texture2D(u_particles, v_tex_pos);
    vec2 pos = vec2(
        color.r / 255.0 + color.b,
        color.g / 255.0 + color.a); // decode particle position from pixel RGBA

    vec2 velocity = mix(u_wind_min, u_wind_max, lookup_wind(u_wind_offset + pos * u_wind_scale));
    float speed_t = length(velocity) / length(u_wind_max);

    // screen space (y down), no projection: move by speed × frame time
    pos = pos + velocity * u_speed;

    // a random seed to use for the particle drop
    vec2 seed = v_tex_pos * 4096.0 + pos * 113.0 + u_rand_seed * 1000.0;

    // drop rate is a chance a particle will restart at random position, to avoid degeneration;
    // particles that leave the screen always restart
    float drop_rate = u_drop_rate + speed_t * u_drop_rate_bump;
    float outside = float(pos.x < 0.0 || pos.y < 0.0 || pos.x >= 1.0 || pos.y >= 1.0);
    float drop = max(step(1.0 - drop_rate, rand(seed)), outside);

    vec2 random_pos = vec2(
        rand(seed + 17.3),
        rand(seed + 41.9));
    pos = clamp(mix(pos, random_pos, drop), 0.0, 0.9999);

    // encode the new particle position back into RGBA
    gl_FragColor = vec4(
        fract(pos * 255.0),
        floor(pos * 255.0) / 255.0);
}`;

// Particle state rescale (Clio): positions are fractions of the scene, so a larger scene
// multiplies them by old/new size; the particles keep their place on screen.
const rescaleFrag = `precision highp float;

uniform highp sampler2D u_particles;
uniform vec2 u_ratio;

varying vec2 v_tex_pos;

void main() {
    vec4 color = texture2D(u_particles, v_tex_pos);
    vec2 pos = vec2(color.r / 255.0 + color.b, color.g / 255.0 + color.a) * u_ratio;
    pos = clamp(pos, 0.0, 0.9999);
    gl_FragColor = vec4(fract(pos * 255.0), floor(pos * 255.0) / 255.0);
}`;

// ---- index.js (WindGL) ------------------------------------------------------------------------

export interface WindField {
  /** Grid size in nodes, and the node values (u, v in [-1, 1]), row-major. */
  cols: number;
  rows: number;
  vx: Float32Array;
  vy: Float32Array;
  /** Screen uv → field texture uv: uv * scale + offset. */
  scale: [number, number];
  offset: [number, number];
}

export class WindGL {
  readonly gl: WebGLRenderingContext;
  fadeOpacity = 0.996; // how fast the particle trails fade on each frame
  speed: [number, number] = [0, 0]; // screen fraction per unit velocity this frame
  dropRate = 0.008; // how often the particles move to a random place
  dropRateBump = 0.01; // drop rate increase relative to individual particle speed
  substeps = 1; // draw + update passes per frame (speed is per substep)
  pointSize: [number, number] = [1, 1]; // min, max diameter in device px
  antialias = false;
  dotEvery = 0; // 0: every step; N: stamp one step in N
  pulse = 0; // 0: steady; N: brightness pulse period in steps
  pulseMin = 1;
  particleAlpha = 0.85;
  background: [number, number, number] = [1, 1, 1];
  /** Up to four colours (0–1 RGB) with weights; unused slots repeat the last colour. */
  colors: [number, number, number][] = [[0, 0, 0]];
  weights: number[] = [1];
  private tick = 0;

  private drawProgram: ProgramWrapper;
  private screenProgram: ProgramWrapper;
  private presentProgram: ProgramWrapper;
  private updateProgram: ProgramWrapper;
  private rescaleProgram: ProgramWrapper | null = null;
  private quadBuffer: WebGLBuffer;
  private framebuffer: WebGLFramebuffer;
  private backgroundTexture!: WebGLTexture;
  private screenTexture!: WebGLTexture;
  private particleStateTexture0!: WebGLTexture;
  private particleStateTexture1!: WebGLTexture;
  private particleIndexBuffer!: WebGLBuffer;
  private particleStateResolution = 0;
  private _numParticles = 0;
  private windTexture: WebGLTexture | null = null;
  private windBytes = new Uint8Array(0);
  private windData: WindField | null = null;

  constructor(gl: WebGLRenderingContext, private readonly rng: Rng) {
    this.gl = gl;

    this.drawProgram = createProgram(gl, drawVert, drawFrag);
    this.screenProgram = createProgram(gl, quadVert, screenFrag);
    this.presentProgram = createProgram(gl, quadVert, presentFrag);
    this.updateProgram = createProgram(gl, updateVert, updateFrag);

    this.quadBuffer = createBuffer(gl, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]));
    this.framebuffer = gl.createFramebuffer()!;

    this.resize();
  }

  resize() {
    const gl = this.gl;
    const emptyPixels = new Uint8Array(gl.canvas.width * gl.canvas.height * 4);
    // screen textures to hold the drawn screen for the previous and the current frame
    this.backgroundTexture = createTexture(gl, gl.NEAREST, emptyPixels, gl.canvas.width, gl.canvas.height);
    this.screenTexture = createTexture(gl, gl.NEAREST, emptyPixels, gl.canvas.width, gl.canvas.height);
  }

  set numParticles(numParticles: number) {
    const gl = this.gl;

    // we create a square texture where each pixel will hold a particle position encoded as RGBA
    const particleRes = (this.particleStateResolution = Math.ceil(Math.sqrt(numParticles)));
    this._numParticles = particleRes * particleRes;

    const particleState = new Uint8Array(this._numParticles * 4);
    for (let i = 0; i < particleState.length; i++) {
      particleState[i] = Math.floor(this.rng() * 256); // randomize the initial particle positions
    }
    // textures to hold the particle state for the current and the next frame
    this.particleStateTexture0 = createTexture(gl, gl.NEAREST, particleState, particleRes, particleRes);
    this.particleStateTexture1 = createTexture(gl, gl.NEAREST, particleState, particleRes, particleRes);

    const particleIndices = new Float32Array(this._numParticles);
    for (let i = 0; i < this._numParticles; i++) particleIndices[i] = i;
    this.particleIndexBuffer = createBuffer(gl, particleIndices);
  }
  get numParticles() {
    return this._numParticles;
  }

  /**
   * Clio: the canvas has grown from (oldWidth, oldHeight) to its current size, keeping its
   * top-left corner. The trails are copied into the top-left of new, larger textures and the
   * particle positions are rescaled, so nothing on screen moves. Presents at once, so the
   * resized canvas never shows an empty frame.
   */
  grow(oldWidth: number, oldHeight: number) {
    const gl = this.gl;
    const W = gl.canvas.width, H = gl.canvas.height;
    const old = this.backgroundTexture; // the latest frame (textures swap after each draw)
    const spare = this.screenTexture;
    const empty = new Uint8Array(W * H * 4);
    this.backgroundTexture = createTexture(gl, gl.NEAREST, empty, W, H);
    this.screenTexture = createTexture(gl, gl.NEAREST, empty, W, H);
    // Scene y runs down from the top, which is the top rows of the texture (high row indices).
    bindFramebuffer(gl, this.framebuffer, this.backgroundTexture);
    gl.viewport(0, H - oldHeight, oldWidth, oldHeight);
    gl.disable(gl.BLEND);
    this.drawTexture(old, 1);
    bindFramebuffer(gl, null);
    gl.deleteTexture(old);
    gl.deleteTexture(spare);

    if (this._numParticles > 0) {
      this.rescaleProgram ??= createProgram(gl, updateVert, rescaleFrag);
      const program = this.rescaleProgram;
      bindFramebuffer(gl, this.framebuffer, this.particleStateTexture1);
      gl.viewport(0, 0, this.particleStateResolution, this.particleStateResolution);
      gl.useProgram(program.program);
      bindAttribute(gl, this.quadBuffer, program.a_pos as number, 2);
      bindTexture(gl, this.particleStateTexture0, 1);
      gl.uniform1i(program.u_particles as WebGLUniformLocation, 1);
      gl.uniform2f(program.u_ratio as WebGLUniformLocation, oldWidth / W, oldHeight / H);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      bindFramebuffer(gl, null);
      const temp = this.particleStateTexture0;
      this.particleStateTexture0 = this.particleStateTexture1;
      this.particleStateTexture1 = temp;
    }
    this.presentLatest();
  }

  /** Clio: present the latest trails again without advancing (after a canvas resize or a colour change). */
  presentLatest() {
    const gl = this.gl;
    bindFramebuffer(gl, null);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.disable(gl.BLEND);
    this.present(this.backgroundTexture);
  }

  /** Clio: release the GPU objects (the context may be reused by nobody, but be tidy). */
  dispose() {
    const gl = this.gl;
    for (const t of [this.backgroundTexture, this.screenTexture, this.particleStateTexture0, this.particleStateTexture1, this.windTexture]) if (t) gl.deleteTexture(t);
    gl.deleteFramebuffer(this.framebuffer);
  }

  /** Upload the current field (replaces setWind's image). */
  setWind(windData: WindField) {
    const gl = this.gl;
    this.windData = windData;
    const n = windData.cols * windData.rows;
    if (this.windBytes.length !== n * 4) {
      if (this.windTexture) gl.deleteTexture(this.windTexture);
      this.windBytes = new Uint8Array(n * 4);
      this.windTexture = createTexture(gl, gl.NEAREST, this.windBytes, windData.cols, windData.rows);
    }
    const b = this.windBytes;
    for (let i = 0, k = 0; i < n; i++, k += 4) {
      b[k] = Math.round((windData.vx[i] + 1) * 127.5);
      b[k + 1] = Math.round((windData.vy[i] + 1) * 127.5);
      b[k + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.windTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, windData.cols, windData.rows, gl.RGBA, gl.UNSIGNED_BYTE, b);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  draw() {
    const gl = this.gl;
    if (!this.windTexture || !this.windData) return;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);

    bindTexture(gl, this.windTexture, 0);
    bindTexture(gl, this.particleStateTexture0, 1);

    this.drawScreen();
    this.updateParticles();
  }

  /** Empty both screen textures (trails). */
  clear() {
    const gl = this.gl;
    for (const t of [this.backgroundTexture, this.screenTexture]) {
      bindFramebuffer(gl, this.framebuffer, t);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    bindFramebuffer(gl, null);
  }

  private drawScreen() {
    const gl = this.gl;
    // draw the screen into a temporary framebuffer to retain it as the background on the next frame
    bindFramebuffer(gl, this.framebuffer, this.screenTexture);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);

    this.drawTexture(this.backgroundTexture, this.fadeOpacity);
    for (let k = 0; k < this.substeps; k++) {
      if (k > 0) {
        bindFramebuffer(gl, this.framebuffer, this.screenTexture);
        gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.drawParticles();
      gl.disable(gl.BLEND);
      // All but the last update happen here; the last one runs after presenting, as upstream.
      if (k < this.substeps - 1) {
        this.updateParticles();
        bindTexture(gl, this.particleStateTexture0, 1);
      }
    }

    bindFramebuffer(gl, null);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    this.present(this.screenTexture);

    // save the current screen as the background for the next frame
    const temp = this.backgroundTexture;
    this.backgroundTexture = this.screenTexture;
    this.screenTexture = temp;
  }

  private drawTexture(texture: WebGLTexture, opacity: number) {
    const gl = this.gl;
    const program = this.screenProgram;
    gl.useProgram(program.program);

    bindAttribute(gl, this.quadBuffer, program.a_pos as number, 2);
    bindTexture(gl, texture, 2);
    gl.uniform1i(program.u_screen as WebGLUniformLocation, 2);
    gl.uniform1f(program.u_opacity as WebGLUniformLocation, opacity);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private present(texture: WebGLTexture) {
    const gl = this.gl;
    const program = this.presentProgram;
    gl.useProgram(program.program);
    bindAttribute(gl, this.quadBuffer, program.a_pos as number, 2);
    bindTexture(gl, texture, 2);
    gl.uniform1i(program.u_screen as WebGLUniformLocation, 2);
    gl.uniform3f(program.u_bg as WebGLUniformLocation, ...this.background);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private drawParticles() {
    const gl = this.gl;
    const program = this.drawProgram;
    const wind = this.windData!;
    gl.useProgram(program.program);

    bindAttribute(gl, this.particleIndexBuffer, program.a_index as number, 1);

    gl.uniform1i(program.u_wind as WebGLUniformLocation, 0);
    gl.uniform1i(program.u_particles as WebGLUniformLocation, 1);

    gl.uniform1f(program.u_particles_res as WebGLUniformLocation, this.particleStateResolution);
    gl.uniform2f(program.u_point_size as WebGLUniformLocation, ...this.pointSize);
    gl.uniform1f(program.u_rim as WebGLUniformLocation, this.antialias ? 1 : 0);
    gl.uniform1f(program.u_aa as WebGLUniformLocation, this.antialias ? 1 : 0);
    gl.uniform1f(program.u_dot_every as WebGLUniformLocation, this.dotEvery);
    gl.uniform1f(program.u_tick as WebGLUniformLocation, this.tick);
    gl.uniform1f(program.u_pulse as WebGLUniformLocation, this.pulse);
    gl.uniform1f(program.u_pulse_min as WebGLUniformLocation, this.pulseMin);
    this.tick = (this.tick + 1) % 1000000;
    gl.uniform1f(program.u_alpha as WebGLUniformLocation, this.particleAlpha);
    const cols = [0, 1, 2, 3].map((i) => this.colors[Math.min(i, this.colors.length - 1)]);
    gl.uniform3fv(program["u_colors[0]"] as WebGLUniformLocation, cols.flat());
    const total = this.weights.reduce((a, b) => a + b, 0) || 1;
    const cum: number[] = [];
    let acc = 0;
    for (let i = 0; i < 3; i++) { acc += (this.weights[i] ?? 0) / total; cum.push(this.weights.length > i + 1 ? acc : 2); }
    gl.uniform3f(program.u_weights as WebGLUniformLocation, cum[0], cum[1], cum[2]);
    gl.uniform2f(program.u_wind_min as WebGLUniformLocation, -1, -1);
    gl.uniform2f(program.u_wind_max as WebGLUniformLocation, 1, 1);
    gl.uniform2f(program.u_wind_scale as WebGLUniformLocation, ...wind.scale);
    gl.uniform2f(program.u_wind_offset as WebGLUniformLocation, ...wind.offset);

    gl.drawArrays(gl.POINTS, 0, this._numParticles);
  }

  private updateParticles() {
    const gl = this.gl;
    const wind = this.windData!;
    bindFramebuffer(gl, this.framebuffer, this.particleStateTexture1);
    gl.viewport(0, 0, this.particleStateResolution, this.particleStateResolution);

    const program = this.updateProgram;
    gl.useProgram(program.program);

    bindAttribute(gl, this.quadBuffer, program.a_pos as number, 2);

    gl.uniform1i(program.u_wind as WebGLUniformLocation, 0);
    gl.uniform1i(program.u_particles as WebGLUniformLocation, 1);

    gl.uniform1f(program.u_rand_seed as WebGLUniformLocation, this.rng());
    gl.uniform2f(program.u_wind_res as WebGLUniformLocation, wind.cols, wind.rows);
    gl.uniform2f(program.u_wind_min as WebGLUniformLocation, -1, -1);
    gl.uniform2f(program.u_wind_max as WebGLUniformLocation, 1, 1);
    gl.uniform2f(program.u_wind_scale as WebGLUniformLocation, ...wind.scale);
    gl.uniform2f(program.u_wind_offset as WebGLUniformLocation, ...wind.offset);
    gl.uniform2f(program.u_speed as WebGLUniformLocation, ...this.speed);
    gl.uniform1f(program.u_drop_rate as WebGLUniformLocation, this.dropRate);
    gl.uniform1f(program.u_drop_rate_bump as WebGLUniformLocation, this.dropRateBump);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    bindFramebuffer(gl, null);

    // swap the particle state textures so the new one becomes the current one
    const temp = this.particleStateTexture0;
    this.particleStateTexture0 = this.particleStateTexture1;
    this.particleStateTexture1 = temp;
  }
}
