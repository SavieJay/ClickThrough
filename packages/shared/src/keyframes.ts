export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Keyframe extends Box {
  t: number;
}

const easeInOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

/** Interpolate a hotspot's box at time t. Falls back to `base` when there are no keyframes. */
export function boxAt(
  keyframes: Keyframe[],
  t: number,
  base: Box,
  easing: 'linear' | 'ease-in-out' | 'step' = 'linear',
): Box {
  if (!keyframes.length) return base;
  const ks = [...keyframes].sort((a, b) => a.t - b.t);
  if (t <= ks[0]!.t) return pick(ks[0]!);
  const last = ks[ks.length - 1]!;
  if (t >= last.t) return pick(last);
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i]!;
    const b = ks[i + 1]!;
    if (t >= a.t && t <= b.t) {
      if (easing === 'step') return pick(a);
      let p = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      if (easing === 'ease-in-out') p = easeInOut(p);
      return {
        x: a.x + (b.x - a.x) * p,
        y: a.y + (b.y - a.y) * p,
        width: a.width + (b.width - a.width) * p,
        height: a.height + (b.height - a.height) * p,
      };
    }
  }
  return pick(last);
}

function pick(k: Keyframe): Box {
  return { x: k.x, y: k.y, width: k.width, height: k.height };
}
