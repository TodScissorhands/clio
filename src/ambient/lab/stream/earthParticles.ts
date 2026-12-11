/*
 * Canvas 2D particle animation, adapted from earth by Cameron Beccario:
 * https://github.com/cambecc/earth — public/libs/earth/1.0.0/earth.js (animate(): evolve/draw)
 * and public/libs/earth/1.0.0/micro.js (windIntensityColorScale).
 *
 * The MIT License (MIT)
 *
 * Copyright (c) 2014 Cameron Beccario
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 *
 * Changes for the Clio motion lab (lab only, not shipped):
 * - TypeScript; the animation loop is driven by the lab stage scheduler (no setTimeout loop).
 * - The wind grid and globe projection are replaced by the lab's drifting noise flow field in
 *   screen space; vectors are scaled by speed × frame time instead of per-frame units.
 * - The white intensity scale becomes theme ink at increasing alpha.
 * - The fade alpha is derived from a trail length in seconds; every eighth frame fades a little
 *   more so 8-bit rounding cannot leave ghost trails (destination-in at 0.97 stalls below
 *   ~6% alpha).
 * - Field vectors are written into a reused buffer instead of a new array per particle.
 * - Seeded random numbers for reproducible lab runs.
 */
import type { Rng } from "../../core/rng";

export const INTENSITY_SCALE_STEP = 10; // step size of particle intensity color scale
export const MAX_PARTICLE_AGE = 100; // max number of frames a particle is drawn before regeneration

interface Particle {
  x: number;
  y: number;
  xt: number;
  yt: number;
  age: number;
}

/** Screen-space vector field: writes [u, v, magnitude] in px per frame; false where undefined. */
export interface ParticleField {
  (x: number, y: number, out: Float32Array): boolean;
  isDefined(x: number, y: number): boolean;
  randomize(o: Particle): Particle;
}

/** micro.js windIntensityColorScale, in theme ink: alpha instead of grey level. */
export function inkIntensityColorScale(rgb: readonly number[], step: number, maxWind: number) {
  const result: string[] = [];
  for (let j = 85; j <= 255; j += step) {
    result.push(`rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${(j / 255).toFixed(3)})`);
  }
  const indexFor = (m: number) => Math.floor((Math.min(m, maxWind) / maxWind) * (result.length - 1));
  return { styles: result, indexFor };
}

export function createEarthAnimation(field: ParticleField, particleCount: number, colorStyles: ReturnType<typeof inkIntensityColorScale>, rng: Rng) {
  const buckets: Particle[][] = colorStyles.styles.map(() => []);
  const particles: Particle[] = [];
  for (let i = 0; i < particleCount; i++) {
    particles.push(field.randomize({ x: 0, y: 0, xt: 0, yt: 0, age: Math.floor(rng() * (MAX_PARTICLE_AGE + 1)) }));
  }
  const v = new Float32Array(3);
  let frames = 0;

  function evolve() {
    for (const bucket of buckets) bucket.length = 0;
    for (const particle of particles) {
      if (particle.age > MAX_PARTICLE_AGE) {
        field.randomize(particle).age = 0;
      }
      const x = particle.x;
      const y = particle.y;
      if (!field(x, y, v)) {
        particle.age = MAX_PARTICLE_AGE; // particle has escaped the grid, never to return...
      } else {
        const xt = x + v[0];
        const yt = y + v[1];
        if (field.isDefined(xt, yt)) {
          // Path from (x,y) to (xt,yt) is visible, so add this particle to the appropriate draw bucket.
          particle.xt = xt;
          particle.yt = yt;
          buckets[colorStyles.indexFor(v[2])].push(particle);
        } else {
          // Particle isn't visible, but it still moves through the field.
          particle.x = xt;
          particle.y = yt;
        }
      }
      particle.age += 1;
    }
  }

  function draw(g: CanvasRenderingContext2D, bounds: { x: number; y: number; width: number; height: number }, fadeAlpha: number, lineWidth: number) {
    // Fade existing particle trails.
    const prev = g.globalCompositeOperation;
    g.globalCompositeOperation = "destination-in";
    g.fillStyle = `rgba(0, 0, 0, ${frames % 8 === 7 ? Math.max(0, fadeAlpha - 0.12) : fadeAlpha})`;
    g.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    g.globalCompositeOperation = prev;
    frames++;

    // Draw new particle trails.
    g.lineWidth = lineWidth;
    buckets.forEach((bucket, i) => {
      if (bucket.length > 0) {
        g.beginPath();
        g.strokeStyle = colorStyles.styles[i];
        for (const particle of bucket) {
          g.moveTo(particle.x, particle.y);
          g.lineTo(particle.xt, particle.yt);
          particle.x = particle.xt;
          particle.y = particle.yt;
        }
        g.stroke();
      }
    });
  }

  return { evolve, draw, count: particleCount };
}
