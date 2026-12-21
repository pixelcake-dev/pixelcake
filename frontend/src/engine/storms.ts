/**
 * Network Engine — Broadcast storms
 *
 * A loop of bridges that no switch breaks: once spanning tree has blocked
 * what it blocks (see ./stp), a frame sent to everybody goes round and round
 * what is left, and round again, until nothing else gets through.
 *
 *  - It takes a switch with spanning tree turned off in the loop. A loop of
 *    access points and hubs alone is not judged.
 *  - It is a storm in the VLANs that really go round, by the rules a frame
 *    is delivered by (see ./frames): a cable that does not carry a VLAN
 *    breaks the loop for it, and so does a port that drops it. A trunk's
 *    native VLAN crosses untagged, so two ends with different native VLANs
 *    take a frame from one VLAN into the other on the way round.
 *  - It takes down the VLAN on every bridge its broadcast gets to, not only
 *    on the loop: across bridges, as any broadcast (see broadcastReach in
 *    ./l2), over the ports that are not blocked.
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { NetworkDevice } from '@/types';
import { hasInterfaceAddresses } from './addressing';
import { enterBridge, leave } from './frames';
import { subInterfacesOf } from './interfaces';
import type { DeviceInterface } from './interfaces';
import type { StormHit, StpStorm, UpCable } from './stp';
import { forwardingRole, isSwitchLike } from './topology';
import type { Topology } from './types';
import { DEFAULT_VLAN, isVlanAware, portVlanMode } from './vlan';

/** A cable between two bridges, one way */
interface Way {
  id: number;
  /** The cable: the same number in both directions */
  cable: number;
  from: NetworkDevice;
  near: DeviceInterface | undefined;
  to: NetworkDevice;
  far: DeviceInterface | undefined;
}

/** A frame that arrives in a bridge by a cable */
interface Arrival {
  way: Way;
  /** VLAN it is in inside a VLAN-aware bridge, tag it carries inside another */
  vlan: number | undefined;
}

const keyOf = (arrival: Arrival): string => `${arrival.way.id}|${arrival.vlan ?? ''}`;

/** The frame after one more cable: how it arrives at the other end, if it does */
function cross(way: Way, vlan: number | undefined, aware: (device: NetworkDevice) => boolean): Arrival | undefined {
  const inside = aware(way.from)
    ? { device: way.from, vlan, frame: { crossedAware: true } }
    : { device: way.from, frame: { crossedAware: true, tag: vlan } };
  const left = leave(inside, way.near);
  if ('reason' in left) return undefined;
  const entered = enterBridge(way.to, way.far, left.frame, way.from, [], []);
  if ('reason' in entered) return undefined;
  return { way, vlan: entered.vlans[0] ?? left.frame.tag };
}

/**
 * The loops drawn with these cables, in groups: any two cables of a group
 * lie on one loop (biconnected parts). Each cable once, whatever its way;
 * those on no loop are left out.
 */
function blocksOf(ways: Way[]): Way[][] {
  const around = new Map<string, Way[]>();
  for (const way of ways) {
    const list = around.get(way.from.id);
    if (list) list.push(way);
    else around.set(way.from.id, [way]);
  }

  const order = new Map<string, number>();
  const pending: Way[] = [];
  const blocks: Way[][] = [];
  /** Depth first from a device; the lowest device met from there on */
  const visit = (id: string, by: number | undefined): number => {
    const place = order.size;
    order.set(id, place);
    let low = place;
    for (const way of around.get(id) ?? []) {
      if (way.cable === by) continue;
      const known = order.get(way.to.id);
      if (known !== undefined) {
        if (known < place) pending.push(way);
        low = Math.min(low, known);
        continue;
      }
      const mark = pending.length;
      pending.push(way);
      const below = visit(way.to.id, way.cable);
      low = Math.min(low, below);
      if (below >= place) {
        const block = pending.splice(mark);
        if (block.length > 1) blocks.push(block);
      }
    }
    return low;
  };
  for (const id of around.keys()) if (!order.has(id)) visit(id, undefined);
  return blocks;
}

/** The arrivals a frame goes through again and again, in groups: each leads to all the others of its group */
function circles(arrivals: Arrival[], next: (arrival: Arrival) => Arrival[]): Arrival[][] {
  const among = new Map(arrivals.map(arrival => [keyOf(arrival), arrival] as const));
  const onward = (arrival: Arrival) => next(arrival).filter(following => among.has(keyOf(following)));

  // Tarjan's strongly connected parts, with a stack of its own: a drawing
  // can have more arrivals than calls can be nested
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open: Arrival[] = [];
  const isOpen = new Set<string>();
  const found: Arrival[][] = [];
  for (const start of arrivals) {
    if (index.has(keyOf(start))) continue;
    const work: Array<{ arrival: Arrival; key: string; rest: Arrival[] }> = [];
    const enter = (arrival: Arrival) => {
      const key = keyOf(arrival);
      low.set(key, index.size);
      index.set(key, index.size);
      open.push(arrival);
      isOpen.add(key);
      work.push({ arrival, key, rest: onward(arrival) });
    };
    const lower = (key: string, value: number) => low.set(key, Math.min(low.get(key) as number, value));

    enter(start);
    while (work.length > 0) {
      const { key, rest } = work[work.length - 1];
      const following = rest.pop();
      if (following) {
        const other = keyOf(following);
        if (!index.has(other)) enter(following);
        else if (isOpen.has(other)) lower(key, index.get(other) as number);
        continue;
      }
      work.pop();
      const caller = work[work.length - 1];
      if (caller) lower(caller.key, low.get(key) as number);
      if (low.get(key) !== index.get(key)) continue;
      const part: Arrival[] = [];
      for (let last = open.pop(); last; last = open.pop()) {
        isOpen.delete(keyOf(last));
        part.push(last);
        if (keyOf(last) === key) break;
      }
      // (an arrival alone never leads to itself: no cable is taken back)
      if (part.length > 1) found.push(part);
    }
  }
  return found;
}

/** The VLANs written anywhere in each part of the drawing that frames can cross, by device id */
function vlansAround(devices: NetworkDevice[], cables: UpCable[]): Map<string, Set<number>> {
  const around = new Map<string, Set<number>>();
  const carries = (device: NetworkDevice) => {
    const role = forwardingRole(device);
    return role !== 'host' && !(role === 'router' && hasInterfaceAddresses(device));
  };
  const written = (device: NetworkDevice): number[] => [
    ...(device.vlan ?? []),
    ...(device.ports ?? []).flatMap(port => {
      const mode = portVlanMode(port);
      return mode.kind === 'trunk' ? [...mode.vlans, mode.native] : [mode.vlan];
    }),
  ];
  /** What a device that does not carry frames sends into the part: its own VLANs, those of its sub-interfaces */
  const sent = (device: NetworkDevice): number[] => [
    ...(device.vlan ?? []),
    ...(device.ports ?? []).flatMap(port => subInterfacesOf(device, port).map(sub => sub.vlan)),
  ];
  for (const device of devices) {
    if (carries(device)) around.set(device.id, new Set([DEFAULT_VLAN, ...written(device)]));
  }
  for (const { ends } of cables) {
    const [a, b] = [around.get(ends[0].device.id), around.get(ends[1].device.id)];
    if (a && b && a !== b) {
      for (const vlan of b) a.add(vlan);
      for (const [id, set] of around) if (set === b) around.set(id, a);
    } else if (a && !b) {
      for (const vlan of sent(ends[1].device)) a.add(vlan);
    } else if (b && !a) {
      for (const vlan of sent(ends[0].device)) b.add(vlan);
    }
  }
  return around;
}

/**
 * The storms of a drawing, and what they take down. `cables`: those that are
 * up and not blocked at either end.
 */
export function findStorms(
  topo: Topology,
  cables: UpCable[]
): { storms: StpStorm[]; stormed: Map<string, Map<number | undefined, StormHit>> } {
  const stormed = new Map<string, Map<number | undefined, StormHit>>();
  const isOff = (device: NetworkDevice) =>
    isSwitchLike(device) && device.stp?.enabled === false && forwardingRole(device) === 'bridge';
  if (!topo.devices.some(isOff)) return { storms: [], stormed };

  // Every cable between two bridges, both ways
  const ways: Way[] = [];
  const leaving = new Map<string, Way[]>();
  for (const { index, ends } of cables) {
    if (ends.some(end => forwardingRole(end.device) !== 'bridge')) continue;
    for (const [near, far] of [ends, [ends[1], ends[0]]]) {
      const way: Way = {
        id: ways.length,
        cable: index,
        from: near.device,
        near: near.iface,
        to: far.device,
        far: far.iface,
      };
      ways.push(way);
      const list = leaving.get(way.from.id);
      if (list) list.push(way);
      else leaving.set(way.from.id, [way]);
    }
  }
  const awareness = new Map<string, boolean>();
  const aware = (device: NetworkDevice): boolean => {
    const known = awareness.get(device.id);
    if (known !== undefined) return known;
    const answer = isVlanAware(device);
    awareness.set(device.id, answer);
    return answer;
  };
  const steps = new Map<string, Arrival[]>();
  /** Where a frame that arrived goes next: out of every other cable of the bridge */
  const next = (arrival: Arrival): Arrival[] => {
    const key = keyOf(arrival);
    const known = steps.get(key);
    if (known) return known;
    const list = (leaving.get(arrival.way.to.id) ?? [])
      .filter(way => way.cable !== arrival.way.cable)
      .map(way => cross(way, arrival.vlan, aware))
      .filter(following => following !== undefined);
    steps.set(key, list);
    return list;
  };

  // A loop on the drawing, with one of them in it? Only switches with
  // spanning tree off, access points and the like can be: the others broke
  // theirs
  if (!blocksOf(ways).some(block => block.some(way => isOff(way.from) || isOff(way.to)))) {
    return { storms: [], stormed };
  }

  // Then whether a frame really goes round, and round what. It may go
  // through two loops that only touch: each is told on its own when it does
  // go round it, and together when it takes the two of them (a VLAN that
  // changes number in one, and back in the other)
  const loops: Arrival[][] = [];
  const tell = (arrivals: Arrival[]): void => {
    if (arrivals.some(({ way }) => isOff(way.to))) loops.push(arrivals);
  };
  const refine = (arrivals: Arrival[]): void => {
    const used = new Set(arrivals.map(({ way }) => way.cable));
    const parts = blocksOf(ways.filter(way => used.has(way.cable))).flatMap(block => {
      const inBlock = new Set(block.map(way => way.cable));
      return circles(arrivals.filter(({ way }) => inBlock.has(way.cable)), next);
    });
    if (parts.length === 0) tell(arrivals);
    for (const part of parts) {
      if (part.length === arrivals.length) tell(part);
      else refine(part);
    }
  };
  const around = vlansAround(topo.devices, cables);
  const starts = new Map<string, Arrival>();
  for (const way of ways) {
    const written = [...(around.get(way.from.id) ?? [])];
    // (the default VLAN is never tagged)
    const vlans: Array<number | undefined> = aware(way.from)
      ? written
      : [undefined, ...written.filter(vlan => vlan !== DEFAULT_VLAN)];
    for (const vlan of vlans) {
      const arrival = cross(way, vlan, aware);
      if (arrival) starts.set(keyOf(arrival), arrival);
    }
  }
  for (const part of circles([...starts.values()], next)) refine(part);
  if (loops.length === 0) return { storms: [], stormed };

  // One storm for each set of devices, whatever way and VLAN goes round
  const place = new Map(topo.devices.map((device, at) => [device.id, at] as const));
  const placeOf = (device: NetworkDevice) => place.get(device.id) ?? Infinity;
  const found = new Map<string, { storm: StpStorm; loops: Array<{ arrivals: Arrival[]; vlans?: number[] }> }>();
  for (const arrivals of loops) {
    const devices = [...new Set(arrivals.map(({ way }) => way.to))].sort((a, b) => placeOf(a) - placeOf(b));
    const inAware = arrivals.flatMap(({ way, vlan }) => (aware(way.to) && vlan !== undefined ? [vlan] : []));
    const vlans = inAware.length > 0 ? [...new Set(inAware)].sort((a, b) => a - b) : undefined;
    const key = devices.map(device => device.id).join('|');
    const known = found.get(key);
    if (known) known.loops.push({ arrivals, vlans });
    else found.set(key, { storm: { devices }, loops: [{ arrivals, vlans }] });
  }
  const list = [...found.values()].sort((a, b) => {
    const [one, other] = [a.storm.devices.map(placeOf), b.storm.devices.map(placeOf)];
    for (let at = 0; at < Math.min(one.length, other.length); at++) {
      if (one[at] !== other[at]) return one[at] - other[at];
    }
    return one.length - other.length;
  });

  const rounds: Array<{ hit: StormHit; arrivals: Arrival[] }> = [];
  for (const { storm, loops: turns } of list) {
    const vlans = [...new Set(turns.flatMap(turn => turn.vlans ?? []))].sort((a, b) => a - b);
    if (vlans.length > 0) storm.vlans = vlans;
    turns.sort((a, b) => (a.vlans?.[0] ?? 0) - (b.vlans?.[0] ?? 0));
    for (const turn of turns) {
      rounds.push({ hit: turn.vlans ? { storm, vlans: turn.vlans } : { storm }, arrivals: turn.arrivals });
    }
  }

  const strike = ({ way, vlan }: Arrival, hit: StormHit) => {
    const hits = stormed.get(way.to.id) ?? new Map<number | undefined, StormHit>();
    if (!hits.has(vlan)) hits.set(vlan, hit);
    stormed.set(way.to.id, hits);
  };
  // Each loop first (its devices are named by their own storm), then what
  // the broadcast of each gets to
  for (const { hit, arrivals } of rounds) for (const arrival of arrivals) strike(arrival, hit);
  for (const { hit, arrivals } of rounds) {
    const queue = [...arrivals];
    const met = new Set(queue.map(keyOf));
    for (let head = 0; head < queue.length; head++) {
      strike(queue[head], hit);
      for (const following of next(queue[head])) {
        if (met.has(keyOf(following))) continue;
        met.add(keyOf(following));
        queue.push(following);
      }
    }
  }
  return { storms: list.map(entry => entry.storm), stormed };
}
