/**
 * The mark of a blocked port, on a cable.
 *
 * A thin bar across the cable, a little way in from the end that is blocked,
 * so that one sees which switch blocks. The canvas (CustomEdge) and the
 * picture of the drawing (drawingImage) both take its place from here: the
 * same path, the same end, the same bar. Pure: no React, no stores.
 */

import type { CableEnd } from '@/engine';

/** Measures of the mark, in the units of the drawing */
export const BLOCKED_MARK = {
  /**
   * How far from the end of the cable the bar sits: out of the frame of the device (its sides are
   * about 27 from where a cable ends), which would take the pointer in its place
   */
  distance: 36,
  /** A short cable keeps the bar this fraction of its length from the end, at most */
  nearestShare: 0.3,
  /** Half of the length of the bar: it stands out of a cable that is 4 thick */
  half: 7,
  /** Thickness of the bar */
  width: 2,
  /** Thickness of the invisible stroke that takes the pointer (the bar alone is hard to hit) */
  hit: 14,
} as const;

export interface BlockedBar {
  /** The cable end it is at */
  end: CableEnd;
  /** Where the bar crosses the cable */
  x: number;
  y: number;
  /** The two ends of the bar */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Point {
  x: number;
  y: number;
}

/** Steps a curved corner is cut into to measure along it */
const CURVE_STEPS = 6;

/**
 * The points of a path made of M, L and Q commands, in capitals (what
 * getSmoothStepPath gives); a curve is taken as a few straight pieces.
 */
function polyline(path: string): Point[] {
  const points: Point[] = [];
  const tokens = path.match(/[MLQ]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  let command = '';
  let numbers: number[] = [];
  const flush = (): void => {
    if (command === 'M' || command === 'L') {
      for (let i = 0; i + 1 < numbers.length; i += 2) points.push({ x: numbers[i], y: numbers[i + 1] });
    } else if (command === 'Q') {
      for (let i = 0; i + 3 < numbers.length; i += 4) {
        const from = points[points.length - 1];
        const [cx, cy, x, y] = numbers.slice(i, i + 4);
        if (!from) continue;
        for (let step = 1; step <= CURVE_STEPS; step++) {
          const t = step / CURVE_STEPS;
          const u = 1 - t;
          points.push({
            x: u * u * from.x + 2 * u * t * cx + t * t * x,
            y: u * u * from.y + 2 * u * t * cy + t * t * y,
          });
        }
      }
    }
    numbers = [];
  };
  for (const token of tokens) {
    if (/^[MLQ]$/i.test(token)) {
      flush();
      command = token.toUpperCase();
    } else {
      numbers.push(Number(token));
    }
  }
  flush();
  return points;
}

/**
 * The bar of a blocked end of a cable drawn along `path` (from its source to
 * its target). Null when the path has no length.
 */
export function blockedBarAt(path: string, end: CableEnd): BlockedBar | null {
  const points = polyline(path);
  if (end === 'target') points.reverse();
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  if (!(length > 0)) return null;

  let left = Math.min(BLOCKED_MARK.distance, length * BLOCKED_MARK.nearestShare);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const piece = Math.hypot(b.x - a.x, b.y - a.y);
    if (piece === 0) continue;
    if (left > piece && i < points.length - 1) {
      left -= piece;
      continue;
    }
    const along = Math.min(left, piece) / piece;
    const x = a.x + (b.x - a.x) * along;
    const y = a.y + (b.y - a.y) * along;
    // The bar stands across the cable: along the normal of this piece
    const nx = -(b.y - a.y) / piece;
    const ny = (b.x - a.x) / piece;
    const half = BLOCKED_MARK.half;
    return { end, x, y, x1: x - nx * half, y1: y - ny * half, x2: x + nx * half, y2: y + ny * half };
  }
  return null;
}

/** The bars of the blocked ends of a cable, source first */
export function blockedBars(path: string, ends: readonly CableEnd[]): BlockedBar[] {
  const bars: BlockedBar[] = [];
  for (const end of ['source', 'target'] as const) {
    if (!ends.includes(end)) continue;
    const bar = blockedBarAt(path, end);
    if (bar) bars.push(bar);
  }
  return bars;
}
