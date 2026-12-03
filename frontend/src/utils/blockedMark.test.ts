/**
 * The bar of a blocked port: where it sits on a cable, which way it stands,
 * for either end and for any shape of the path.
 */

import { describe, it, expect } from 'vitest';
import { BLOCKED_MARK, blockedBarAt, blockedBars } from './blockedMark';
import { DEVICE_METRICS, cableEnd, deviceHeight } from './deviceGeometry';

const near = (value: number, expected: number) => expect(value).toBeCloseTo(expected, 5);

describe('blockedBarAt', () => {
  it('stands across a straight cable, a little way in from the end that is blocked', () => {
    const source = blockedBarAt('M 0,0L 300,0', 'source');
    expect(source).not.toBeNull();
    near(source!.x, BLOCKED_MARK.distance);
    near(source!.y, 0);
    // across: straight up and down, half a bar each way
    near(source!.x1, source!.x2);
    near(Math.abs(source!.y1 - source!.y2), 2 * BLOCKED_MARK.half);

    const target = blockedBarAt('M 0,0L 300,0', 'target');
    near(target!.x, 300 - BLOCKED_MARK.distance);
    near(target!.y, 0);
  });

  it('is far enough from the end to leave the connection point alone, and sticks out of the cable', () => {
    expect(BLOCKED_MARK.distance).toBeGreaterThan(8);
    expect(BLOCKED_MARK.half * 2).toBeGreaterThan(4 + 2);
  });

  it('is out of the frame of a switch, which would take the pointer in its place', () => {
    const height = deviceHeight(true);
    const inside = [
      cableEnd('switch', 'left', height).x,
      DEVICE_METRICS.width - cableEnd('switch', 'right', height).x,
      cableEnd('switch', 'top', height).y,
      height - cableEnd('switch', 'bottom', height).y,
    ];
    for (const way of inside) expect(BLOCKED_MARK.distance).toBeGreaterThan(way + BLOCKED_MARK.width);
  });

  it('stands across a cable that goes up or down too', () => {
    const bar = blockedBarAt('M 10,0L 10,200', 'source');
    near(bar!.x, 10);
    near(bar!.y, BLOCKED_MARK.distance);
    near(bar!.y1, bar!.y2);
    near(Math.abs(bar!.x1 - bar!.x2), 2 * BLOCKED_MARK.half);
  });

  it('follows the cable round its corners: the way in is measured along it', () => {
    // 20 down, a rounded corner, then across: the bar of the source is past the corner
    const path = 'M 0,0L 0,20Q 0,30 10,30L 100,30';
    const bar = blockedBarAt(path, 'source')!;
    expect(bar.y).toBeGreaterThan(20);
    expect(bar.x).toBeGreaterThan(0);
    // measured from the other end it is on the long run
    const far = blockedBarAt(path, 'target')!;
    near(far.y, 30);
    near(far.x, 100 - BLOCKED_MARK.distance);
  });

  it('keeps a short cable from putting the bar in the middle of it', () => {
    const bar = blockedBarAt('M 0,0L 40,0', 'source')!;
    near(bar.x, 40 * BLOCKED_MARK.nearestShare);
    const other = blockedBarAt('M 0,0L 40,0', 'target')!;
    near(other.x, 40 - 40 * BLOCKED_MARK.nearestShare);
  });

  it('is nowhere on a path with no length', () => {
    expect(blockedBarAt('', 'source')).toBeNull();
    expect(blockedBarAt('M 5,5L 5,5', 'target')).toBeNull();
  });
});

describe('blockedBars', () => {
  it('gives the bars of the ends that are blocked, source first, and none for the others', () => {
    expect(blockedBars('M 0,0L 300,0', [])).toEqual([]);
    expect(blockedBars('M 0,0L 300,0', ['target']).map(bar => bar.end)).toEqual(['target']);
    expect(blockedBars('M 0,0L 300,0', ['target', 'source']).map(bar => bar.end)).toEqual(['source', 'target']);
  });
});
