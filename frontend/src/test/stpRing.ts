/**
 * Three switches in a ring, for the tests of what the board and the windows
 * say about spanning tree. SW-A is the root (it is the first drawn, and none
 * has a priority of its own); the cable `c`, between SW-B and SW-C, is the one
 * that is blocked, at its target end: port 2 of SW-C.
 *
 *        SW-A
 *   a  /      \  b
 *   SW-B ---- SW-C
 *           c
 */

import { useNetworkStore } from '@/store/networkStore';
import type { NetworkConnection, NetworkDevice } from '@/types';
import { link, port, switchWith } from './networkFixtures';

const sw = (id: string, label: string, mac: string, x: number, y: number): NetworkDevice =>
  switchWith(
    id,
    Array.from({ length: 8 }, (_, index) => port(index + 1)),
    { label, mac, position: { x, y } }
  );

export function ringDevices(): NetworkDevice[] {
  return [
    sw('sw1', 'SW-A', '02:00:00:00:00:01', 150, 0),
    sw('sw2', 'SW-B', '02:00:00:00:00:02', 0, 200),
    sw('sw3', 'SW-C', '02:00:00:00:00:03', 300, 200),
  ];
}

export function ringCables(): NetworkConnection[] {
  return [
    link('sw1', 'sw2', { id: 'a', sourcePort: 1, targetPort: 1, sourceHandle: 'bottom', targetHandle: 'top' }),
    link('sw1', 'sw3', { id: 'b', sourcePort: 2, targetPort: 1, sourceHandle: 'bottom', targetHandle: 'top' }),
    link('sw2', 'sw3', { id: 'c', sourcePort: 2, targetPort: 2, sourceHandle: 'right', targetHandle: 'left' }),
  ];
}

/** The same cables, none of them attached to a port */
export function unboundCables(): NetworkConnection[] {
  return ringCables().map(({ id, source, target, sourceHandle, targetHandle }) => ({
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
  }));
}

/** Puts the ring on the board, as it is saved */
export function loadRing(): void {
  useNetworkStore.setState({ devices: ringDevices(), connections: ringCables() });
}
