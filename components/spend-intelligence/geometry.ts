/**
 * Morphing geometry for the Spend Intelligence chart.
 *
 * Every layer is a band sampled at the same x positions. Bars and smooth flow
 * are two value sets over those samples, and stack / share / ridge are three
 * ways to place a band vertically. Blending any of them is a per-sample lerp,
 * so every change of view is one continuous motion.
 */

export interface Geometry {
  /** Periods. */
  n: number;
  /** Layers. */
  layers: number;
  /** Interior samples per period (odd, so one sits on the period center). */
  s: number;
  /** Samples per period, with the two gap-edge samples. */
  stride: number;
  /** Total samples. */
  m: number;
  /** Per layer, value per period. */
  bar: Float32Array[];
  /** Per layer, smooth value per sample. */
  flow: Float32Array[];
  /** Per layer, peak value (ridge row scale). */
  peak: Float32Array;
}

/** Fritsch-Carlson tangents: a smooth curve that never overshoots its points. */
function monotoneTangents(y: ArrayLike<number>): Float64Array {
  const n = y.length;
  const m = new Float64Array(n);
  if (n < 2) return m;
  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = y[i + 1] - y[i];
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    if (a < 0) m[i] = 0;
    if (b < 0) m[i + 1] = 0;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return m;
}

/** Evaluate the monotone curve at knot position `t` (knot i sits at t = i). */
function evalMonotone(y: ArrayLike<number>, m: Float64Array, t: number): number {
  const n = y.length;
  if (n === 0) return 0;
  if (t <= 0) return y[0];
  if (t >= n - 1) return y[n - 1];
  const i = Math.floor(t);
  const s = t - i;
  const s2 = s * s;
  const s3 = s2 * s;
  const v =
    (2 * s3 - 3 * s2 + 1) * y[i] +
    (s3 - 2 * s2 + s) * m[i] +
    (-2 * s3 + 3 * s2) * y[i + 1] +
    (s3 - s2) * m[i + 1];
  return v > 0 ? v : 0;
}

/** Smooth samples for one value-per-period series (income, trend lines). */
export function sampleSmooth(values: ArrayLike<number>, g: Pick<Geometry, "n" | "stride" | "m">): Float32Array {
  const out = new Float32Array(g.m);
  const tan = monotoneTangents(values);
  for (let i = 0; i < g.n; i++) {
    for (let j = 0; j < g.stride; j++) {
      out[i * g.stride + j] = evalMonotone(values, tan, i + j / (g.stride - 1) - 0.5);
    }
  }
  return out;
}

export function buildGeometry(values: number[][], n: number): Geometry {
  const layers = values.length;
  let s = Math.round(1100 / Math.max(1, n));
  s = Math.max(7, Math.min(49, s));
  if (s % 2 === 0) s += 1;
  const stride = s + 2;
  const m = n * stride;
  const bar: Float32Array[] = [];
  const flow: Float32Array[] = [];
  const peak = new Float32Array(layers);
  for (let k = 0; k < layers; k++) {
    const b = Float32Array.from(values[k]);
    let p = 0;
    for (let i = 0; i < n; i++) if (b[i] > p) p = b[i];
    peak[k] = p;
    bar.push(b);
    flow.push(sampleSmooth(b, { n, stride, m }));
  }
  return { n, layers, s, stride, m, bar, flow, peak };
}

export interface FrameParams {
  /** Visible domain in period units. */
  d0: number;
  d1: number;
  /** Stack scale top, in money. */
  yMax: number;
  /** 0 = bars, 1 = flow. */
  shape: number;
  wStack: number;
  wShare: number;
  wRidge: number;
  /** Bar width as a fraction of its slot. */
  barFrac: number;
  /** 0..1 entrance progress. */
  grow: number;
  /** Per layer visibility, 0..1. */
  vis: ArrayLike<number>;
  /** Blend from the previous values to the current ones, 0..1. */
  mix: number;
}

export interface PlotBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Frame {
  /** First and last sample index inside the drawn range. */
  m0: number;
  m1: number;
  xs: Float32Array;
  tops: Float32Array[];
  bots: Float32Array[];
  /** Top of the whole stack per sample (blended across layouts). */
  crest: Float32Array;
  /** Ridge rows: baseline y and height per layer. */
  rowBase: Float32Array;
  rowH: Float32Array;
}

export function createFrame(g: Geometry): Frame {
  return {
    m0: 0,
    m1: -1,
    xs: new Float32Array(g.m),
    tops: Array.from({ length: g.layers }, () => new Float32Array(g.m)),
    bots: Array.from({ length: g.layers }, () => new Float32Array(g.m)),
    crest: new Float32Array(g.m),
    rowBase: new Float32Array(g.layers),
    rowH: new Float32Array(g.layers),
  };
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/** Fill `out` for the given parameters. `prev` supplies the values to blend from. */
export function computeFrame(
  g: Geometry,
  prev: Geometry | null,
  p: FrameParams,
  box: PlotBox,
  out: Frame,
): Frame {
  const { n, layers, s, stride } = g;
  const span = Math.max(1e-6, p.d1 - p.d0);
  const pxPerPeriod = box.w / span;
  const shape = Math.min(1, Math.max(0, p.shape));
  const gap = (1 - p.barFrac) / 2;
  const mix = prev && prev.m === g.m && prev.layers === layers ? Math.min(1, Math.max(0, p.mix)) : 1;
  const yMax = Math.max(1e-6, p.yMax);
  const baseY = box.y + box.h;

  /** Ridge rows: taller rows for heavier layers, none for hidden ones. */
  let weightSum = 0;
  let maxRoot = 0;
  for (let k = 0; k < layers; k++) maxRoot = Math.max(maxRoot, Math.sqrt(g.peak[k]));
  const weights = new Float32Array(layers);
  for (let k = 0; k < layers; k++) {
    weights[k] = Math.max(Math.sqrt(g.peak[k]), 0.42 * maxRoot) * Math.min(1, Math.max(0, p.vis[k]));
    weightSum += weights[k];
  }
  let cursor = box.y;
  for (let k = 0; k < layers; k++) {
    const h = weightSum > 0 ? (weights[k] / weightSum) * box.h : 0;
    cursor += h;
    out.rowH[k] = h;
    out.rowBase[k] = cursor;
  }

  const first = Math.max(0, Math.floor(p.d0) - 1);
  const last = Math.min(n - 1, Math.ceil(p.d1));
  out.m0 = first * stride;
  out.m1 = (last + 1) * stride - 1;

  const vals = new Float32Array(layers);
  for (let i = first; i <= last; i++) {
    /** Staggered entrance, left to right. */
    const grow = p.grow >= 1 ? 1 : easeOutCubic(Math.min(1, Math.max(0, p.grow * 1.7 - 0.7 * (i / Math.max(1, n - 1)))));
    for (let j = 0; j < stride; j++) {
      const mi = i * stride + j;
      const edge = j === 0 || j === stride - 1;
      const uFlow = i + j / (stride - 1);
      const uBar = edge
        ? j === 0
          ? i + gap
          : i + 1 - gap
        : i + gap + (p.barFrac * (j - 1)) / (s - 1);
      const u = uBar + (uFlow - uBar) * shape;
      out.xs[mi] = box.x + (u - p.d0) * pxPerPeriod;

      let total = 0;
      for (let k = 0; k < layers; k++) {
        const vk = Math.min(1, Math.max(0, p.vis[k]));
        let b = edge ? 0 : g.bar[k][i];
        let f = g.flow[k][mi];
        if (mix < 1 && prev) {
          const pb = edge ? 0 : prev.bar[k][i];
          b = pb + (b - pb) * mix;
          f = prev.flow[k][mi] + (f - prev.flow[k][mi]) * mix;
        }
        const v = (b + (f - b) * shape) * vk;
        vals[k] = v;
        total += v;
      }

      let cum = 0;
      for (let k = 0; k < layers; k++) {
        const v = vals[k];
        let top = 0;
        let bot = 0;
        if (p.wStack > 0.0005) {
          bot += p.wStack * (baseY - ((cum * grow) / yMax) * box.h);
          top += p.wStack * (baseY - (((cum + v) * grow) / yMax) * box.h);
        }
        if (p.wShare > 0.0005) {
          const f0 = total > 1e-9 ? cum / total : 0;
          const f1 = total > 1e-9 ? (cum + v) / total : 0;
          bot += p.wShare * (baseY - f0 * grow * box.h);
          top += p.wShare * (baseY - f1 * grow * box.h);
        }
        if (p.wRidge > 0.0005) {
          const rb = out.rowBase[k];
          const thick = g.peak[k] > 0 ? (v / (g.peak[k] * Math.max(0.0001, p.vis[k]))) * out.rowH[k] * 0.84 * grow : 0;
          bot += p.wRidge * rb;
          top += p.wRidge * (rb - thick);
        }
        out.tops[k][mi] = top;
        out.bots[k][mi] = bot;
        cum += v;
      }
      out.crest[mi] = layers > 0 ? Math.min(out.tops[layers - 1][mi], out.bots[0][mi]) : baseY;
    }
  }
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Closed band path for one layer. */
export function bandPath(f: Frame, k: number): string {
  if (f.m1 < f.m0) return "";
  const top = f.tops[k];
  const bot = f.bots[k];
  let d = "";
  for (let i = f.m0; i <= f.m1; i++) d += `${i === f.m0 ? "M" : "L"}${r1(f.xs[i])} ${r1(top[i])}`;
  for (let i = f.m1; i >= f.m0; i--) d += `L${r1(f.xs[i])} ${r1(bot[i])}`;
  return `${d}Z`;
}

/** Closed silhouette from the stack crest down to `baseY`. */
export function crestPath(f: Frame, baseY: number): string {
  if (f.m1 < f.m0) return "";
  let d = `M${r1(f.xs[f.m0])} ${r1(baseY)}`;
  for (let i = f.m0; i <= f.m1; i++) d += `L${r1(f.xs[i])} ${r1(f.crest[i])}`;
  return `${d}L${r1(f.xs[f.m1])} ${r1(baseY)}Z`;
}

/** Index of the center sample of period `i`. */
export function centerSample(g: Pick<Geometry, "stride">, i: number): number {
  return i * g.stride + (g.stride - 1) / 2;
}

/** "Nice" axis ticks from 0 to max. */
export function niceTicks(max: number, target = 4): number[] {
  if (!(max > 0)) return [0];
  const rough = max / target;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const step = (norm >= 7.5 ? 10 : norm >= 3.5 ? 5 : norm >= 1.5 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(v);
  return out;
}
