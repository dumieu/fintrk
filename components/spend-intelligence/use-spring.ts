"use client";

import { useEffect, useRef, useState } from "react";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

interface Simulation {
  pos: number[];
  vel: number[];
  goal: number[];
  raf: number | null;
  last: number;
}

/**
 * Critically damped springs for a vector of numbers. Re-renders once per frame
 * while anything is still moving.
 *
 * Returns the live values plus `rev`, a string that changes whenever the
 * values do, for memo dependencies. `immediate` snaps to the targets (used
 * while dragging). `initial` seeds the values on mount so an entrance can
 * animate from somewhere else.
 */
export function useSprings(
  targets: readonly number[],
  opts: { immediate?: boolean; initial?: readonly number[]; omega?: number } = {},
): { values: readonly number[]; rev: string } {
  const { immediate = false, initial, omega = 13 } = opts;
  const [frame, setFrame] = useState<{ pos: readonly number[]; tick: number }>(() => ({
    pos: initial && initial.length === targets.length ? [...initial] : [...targets],
    tick: 0,
  }));
  const sim = useRef<Simulation | null>(null);
  const key = targets.join(",");

  /** Leaving a drag: carry on from where the drag left the values. */
  const [wasImmediate, setWasImmediate] = useState(immediate);
  if (wasImmediate !== immediate) {
    setWasImmediate(immediate);
    if (!immediate) setFrame({ pos: [...targets], tick: frame.tick + 1 });
  }

  useEffect(() => {
    const goal = key === "" ? [] : key.split(",").map(Number);
    let s = sim.current;
    if (!s || s.pos.length !== goal.length) {
      if (s?.raf != null) cancelAnimationFrame(s.raf);
      const seed = frame.pos.length === goal.length ? [...frame.pos] : [...goal];
      s = { pos: seed, vel: goal.map(() => 0), goal, raf: null, last: 0 };
      sim.current = s;
    }
    s.goal = goal;
    if (immediate) {
      if (s.raf != null) cancelAnimationFrame(s.raf);
      s.raf = null;
      s.pos = [...goal];
      s.vel = goal.map(() => 0);
      return;
    }
    const state = s;
    const step = (now: number) => {
      const dtAll = Math.min(0.05, Math.max(0.001, (now - state.last) / 1000));
      state.last = now;
      const p = state.pos;
      const v = state.vel;
      const g = state.goal;
      const snap = prefersReducedMotion();
      let moving = false;
      const sub = 3;
      const dt = dtAll / sub;
      for (let i = 0; i < p.length; i++) {
        let x = p[i];
        let dx = v[i];
        if (snap) {
          x = g[i];
          dx = 0;
        } else {
          for (let k = 0; k < sub; k++) {
            const a = -omega * omega * (x - g[i]) - 2 * omega * dx;
            dx += a * dt;
            x += dx * dt;
          }
          const tol = 1e-3 * Math.max(1, Math.abs(g[i]));
          if (Math.abs(x - g[i]) < tol && Math.abs(dx) < tol * omega) {
            x = g[i];
            dx = 0;
          } else {
            moving = true;
          }
        }
        p[i] = x;
        v[i] = dx;
      }
      setFrame((f) => ({ pos: [...p], tick: f.tick + 1 }));
      state.raf = moving ? requestAnimationFrame(step) : null;
    };
    if (state.raf == null) {
      state.last = performance.now();
      state.raf = requestAnimationFrame(step);
    }
    // The first frame seeds the simulation; later frames come from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, immediate, omega]);

  useEffect(
    () => () => {
      const s = sim.current;
      if (s?.raf != null) cancelAnimationFrame(s.raf);
      if (s) s.raf = null;
    },
    [],
  );

  const snapNow = immediate || frame.pos.length !== targets.length;
  return {
    values: snapNow ? targets : frame.pos,
    rev: `${frame.tick}|${targets.length}|${snapNow ? key : ""}`,
  };
}

/** One number eased toward its target (headline figures). */
export function useAnimatedNumber(target: number, durationMs = 700): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const duration = prefersReducedMotion() || !Number.isFinite(target) ? 0 : durationMs;
    const from = Number.isFinite(current.current) ? current.current : 0;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = duration <= 0 ? 1 : Math.min(1, (now - start) / duration);
      const e = 1 - (1 - t) ** 4;
      current.current = t >= 1 ? target : from + (target - from) * e;
      setValue(current.current);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return value;
}
