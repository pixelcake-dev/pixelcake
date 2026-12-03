/**
 * The spanning tree of the drawing on screen, for the components that show
 * it: the cables (the mark of a blocked port) and the windows of a device
 * and of a cable. Like the answers of the panel, it is the one of the
 * drawing as it is now, with the failures simulated in presentation mode
 * while it is on (see liveTopology).
 *
 * It must cost nothing while a device is dragged: then the devices change on
 * every frame, and only their position. The tree is kept, and worked out
 * again only when something it reads changes: another device, another field
 * of one (every one but its position), the cables, the failures. Whoever asks
 * in the meantime gets the very same object, which is also how a test sees
 * that nothing was done.
 */

import { useSyncExternalStore } from 'react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { boundInterface, spanningTree, withFailures } from '@/engine';
import type { CableEnd, Failures, SpanningTree, StpPort } from '@/engine';
import type { NetworkConnection, NetworkDevice } from '@/types';

const NO_FAILURES: Failures = { devices: [], connections: [] };

interface Kept {
  devices: NetworkDevice[];
  connections: NetworkConnection[];
  failures: Failures;
  tree: SpanningTree;
}

let kept: Kept | undefined;

/** The same ids, in the same order */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((id, index) => id === b[index]));
}

/** The two lists are the same devices, moved at most: no field differs but the position */
function sameButPlace(a: NetworkDevice[], b: NetworkDevice[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const before = a[i] as unknown as Record<string, unknown>;
    const after = b[i] as unknown as Record<string, unknown>;
    if (before === after) continue;
    const keys = Object.keys(before);
    if (keys.length !== Object.keys(after).length) return false;
    for (const key of keys) {
      if (key !== 'position' && before[key] !== after[key]) return false;
    }
  }
  return true;
}

/**
 * The spanning tree of a drawing with failures, kept until what it reads
 * changes. Not to be changed by the caller.
 */
export function spanningTreeOf(
  devices: NetworkDevice[],
  connections: NetworkConnection[],
  failures: Failures = NO_FAILURES
): SpanningTree {
  if (
    kept &&
    kept.connections === connections &&
    sameIds(kept.failures.devices, failures.devices) &&
    sameIds(kept.failures.connections, failures.connections) &&
    sameButPlace(kept.devices, devices)
  ) {
    // (the next question compares with the devices of this one: they are the same but for the place)
    kept.devices = devices;
    return kept.tree;
  }
  const tree = spanningTree(withFailures({ devices, connections }, failures));
  kept = { devices, connections, failures, tree };
  return tree;
}

/** The tree of the canvas as it is now, failures of the presentation included; for what is not a component */
export function liveSpanningTree(): SpanningTree {
  const { devices, connections } = useNetworkStore.getState();
  const { active, failedDevices, failedConnections } = usePresentationStore.getState();
  return spanningTreeOf(
    devices,
    connections,
    active ? { devices: failedDevices, connections: failedConnections } : NO_FAILURES
  );
}

/** For a component: the tree, and the component is drawn again when the tree could be another */
export function useSpanningTree(): SpanningTree {
  const devices = useNetworkStore(state => state.devices);
  const connections = useNetworkStore(state => state.connections);
  const active = usePresentationStore(state => state.active);
  const failedDevices = usePresentationStore(state => state.failedDevices);
  const failedConnections = usePresentationStore(state => state.failedConnections);
  return spanningTreeOf(
    devices,
    connections,
    active ? { devices: failedDevices, connections: failedConnections } : NO_FAILURES
  );
}

/** A blocked end of a cable, as the board says it */
export interface BlockedEnd {
  end: CableEnd;
  /** Name of the switch that blocks it */
  device: string;
  /** The port, when the end is attached to one */
  port?: number;
}

/** The number of the port of a switch an end is attached to; none when it is attached to no port */
export function portNumberOf(port: StpPort, device: NetworkDevice): number | undefined {
  const iface = boundInterface(port.connection, device, port.end);
  return iface?.kind === 'port' ? iface.port.id : undefined;
}

/** The blocked ends of one cable, source first; none when it is not blocked anywhere */
export function blockedEndsOf(tree: SpanningTree, connectionId: string): BlockedEnd[] {
  const ends = tree.blocked.get(connectionId);
  if (!ends) return [];
  const found: BlockedEnd[] = [];
  for (const end of ['source', 'target'] as const) {
    if (!ends.has(end)) continue;
    for (const { device, ports } of tree.switches.values()) {
      const port = ports.find(entry => entry.connection.id === connectionId && entry.end === end);
      if (!port) continue;
      const number = portNumberOf(port, device);
      found.push({ end, device: device.label, ...(number === undefined ? {} : { port: number }) });
    }
  }
  return found;
}

/** What a cable asks of the tree: its blocked ends as a short text, '' for none (a text, so it can be compared) */
function blockedKey(connectionId: string): string {
  const found = blockedEndsOf(liveSpanningTree(), connectionId);
  return found.length === 0 ? '' : JSON.stringify(found);
}

function subscribe(listener: () => void): () => void {
  const stops = [useNetworkStore.subscribe(listener), usePresentationStore.subscribe(listener)];
  return () => stops.forEach(stop => stop());
}

/**
 * The blocked ends of a cable. A cable is drawn again only when its own
 * ends change: it asks for a text, which is the same while they do not, and
 * not for the tree, which another cable's change can renew.
 */
export function useBlockedEnds(connectionId: string): BlockedEnd[] {
  const key = useSyncExternalStore(
    subscribe,
    () => blockedKey(connectionId),
    () => ''
  );
  return parseBlockedEnds(key);
}

const parsed = new Map<string, BlockedEnd[]>();

/** What `blockedKey` made of it again; the same list for the same text */
function parseBlockedEnds(key: string): BlockedEnd[] {
  if (key === '') return NONE;
  let list = parsed.get(key);
  if (!list) {
    list = JSON.parse(key) as BlockedEnd[];
    // (a few hundred at most in a session: the texts are short)
    if (parsed.size > 500) parsed.clear();
    parsed.set(key, list);
  }
  return list;
}

const NONE: BlockedEnd[] = [];
