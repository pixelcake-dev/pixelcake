/**
 * The spanning tree of the drawing on screen: kept while a device is dragged,
 * worked out again when something it reads changes, with the failures of the
 * presentation, and handed to each cable as its own blocked ends only.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { loadRing, ringCables, ringDevices } from '@/test/stpRing';
import { link, port, switchWith } from '@/test/networkFixtures';
import { blockedEndsOf, liveSpanningTree, spanningTreeOf, useBlockedEnds, useSpanningTree } from './useSpanningTree';

const network = () => useNetworkStore.getState();
const presentation = () => usePresentationStore.getState();

beforeEach(() => {
  presentation().exit();
  presentation().repairAll();
  loadRing();
});

describe('spanningTreeOf', () => {
  it('is the tree of the drawing: the ring has one blocked end, port 2 of SW-C', () => {
    const tree = liveSpanningTree();
    expect(blockedEndsOf(tree, 'c')).toEqual([{ end: 'target', device: 'SW-C', port: 2 }]);
    expect(blockedEndsOf(tree, 'a')).toEqual([]);
    expect(blockedEndsOf(tree, 'nothing')).toEqual([]);
  });

  it('is not worked out again when a device is only moved (the drag costs nothing)', () => {
    const before = liveSpanningTree();
    for (let frame = 1; frame <= 5; frame++) {
      act(() => network().updateDevice('sw2', { position: { x: frame * 10, y: 200 } }));
      expect(liveSpanningTree()).toBe(before);
    }
    expect(network().devices.find(d => d.id === 'sw2')?.position).toEqual({ x: 50, y: 200 });
  });

  it('is not worked out again for another list of the same devices, moved', () => {
    const cables = ringCables();
    const devices = ringDevices();
    const before = spanningTreeOf(devices, cables);
    const moved = devices.map(d => ({ ...d, position: { x: 1, y: 1 } }));
    // (each device a new object, as a drag makes them: only the place differs)
    expect(spanningTreeOf(moved, cables)).toBe(before);
    // ... and a device that differs in anything else is another drawing
    const renamed = moved.map(d => (d.id === 'sw2' ? { ...d, label: 'SW-Q' } : d));
    expect(spanningTreeOf(renamed, cables)).not.toBe(before);
  });

  it.each([
    ['a priority', () => network().updateDevice('sw3', { stp: { enabled: true, mode: 'RSTP', priority: 4096 } })],
    ['spanning tree turned off', () => network().updateDevice('sw1', { stp: { enabled: false } })],
    ['a name', () => network().updateDevice('sw3', { label: 'SW-Z' })],
    ['an address', () => network().updateDevice('sw1', { mac: '02:00:00:00:00:09' })],
    ['a cable', () => network().removeConnection('b')],
  ])('is worked out again when %s changes', (_what, change) => {
    const before = liveSpanningTree();
    act(change);
    expect(liveSpanningTree()).not.toBe(before);
  });

  it('follows the failures of the presentation while it is on, and only then', () => {
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toHaveLength(1);

    usePresentationStore.setState({ failedConnections: ['a'] });
    // (not presenting: a stale failure in the store is not a failure)
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toHaveLength(1);

    act(() => presentation().enter());
    // (entering is a clean start)
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toHaveLength(1);
    act(() => presentation().toggleConnectionFailure('a'));
    // the ring is cut open at `a`: nothing is blocked any more
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toEqual([]);

    act(() => presentation().repairAll());
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toHaveLength(1);

    act(() => presentation().toggleDeviceFailure('sw1'));
    // the root is down: SW-B and SW-C are joined by `c` alone, nothing to block
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toEqual([]);
    act(() => presentation().exit());
    expect(blockedEndsOf(liveSpanningTree(), 'c')).toHaveLength(1);
  });

  it('names no port for an end that is attached to none', () => {
    const [a, b, c] = ringDevices();
    const unbound = [link('sw1', 'sw2', { id: 'a' }), link('sw1', 'sw3', { id: 'b' }), link('sw2', 'sw3', { id: 'c' })];
    const found = unbound.flatMap(cable => blockedEndsOf(spanningTreeOf([a, b, c], unbound), cable.id));
    expect(found).toEqual([{ end: 'target', device: 'SW-C' }]);
  });

  it('keeps each of two parallel cables apart: one is blocked, the other forwards', () => {
    const two = [
      switchWith('x', [port(1), port(2)], { label: 'SW-X' }),
      switchWith('y', [port(1), port(2)], { label: 'SW-Y' }),
    ];
    const tree = spanningTreeOf(two, [
      link('x', 'y', { id: 'first', sourcePort: 1, targetPort: 1 }),
      link('x', 'y', { id: 'second', sourcePort: 2, targetPort: 2 }),
    ]);
    expect(blockedEndsOf(tree, 'first')).toEqual([]);
    expect(blockedEndsOf(tree, 'second')).toEqual([{ end: 'target', device: 'SW-Y', port: 2 }]);
  });
});

describe('useBlockedEnds', () => {
  it('gives a cable its own blocked ends', () => {
    expect(renderHook(() => useBlockedEnds('c')).result.current).toEqual([
      { end: 'target', device: 'SW-C', port: 2 },
    ]);
    expect(renderHook(() => useBlockedEnds('a')).result.current).toEqual([]);
  });

  it('draws a cable again only when its own ends change: not when a device is moved, not for another cable', () => {
    let drawn = { a: 0, c: 0 };
    const a = renderHook(() => (drawn.a++, useBlockedEnds('a')));
    const c = renderHook(() => (drawn.c++, useBlockedEnds('c')));
    const first = c.result.current;
    drawn = { a: 0, c: 0 };

    for (let frame = 1; frame <= 5; frame++) {
      act(() => network().updateDevice('sw3', { position: { x: 300 + frame, y: 200 } }));
    }
    expect(drawn).toEqual({ a: 0, c: 0 });
    expect(c.result.current).toBe(first);

    // the failure of the presentation opens the port of `c`: only `c` is drawn again
    act(() => presentation().enter());
    act(() => presentation().toggleConnectionFailure('a'));
    expect(c.result.current).toEqual([]);
    expect(drawn.c).toBeGreaterThan(0);
    expect(a.result.current).toEqual([]);
    expect(drawn.a).toBe(0);

    act(() => presentation().repairAll());
    expect(c.result.current).toEqual(first);
  });
});

describe('useSpanningTree', () => {
  it('is the tree of the drawing, and follows it', () => {
    const { result } = renderHook(() => useSpanningTree());
    expect(blockedEndsOf(result.current, 'c')).toHaveLength(1);
    act(() => network().removeConnection('b'));
    expect(blockedEndsOf(result.current, 'c')).toEqual([]);
  });
});
