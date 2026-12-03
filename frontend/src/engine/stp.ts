/**
 * Network Engine — Spanning tree
 *
 * Which switch ports are blocked, for one drawing and one set of failures:
 * one tree for all the VLANs, as RSTP (802.1D-2004) works it out once it has
 * settled. See docs of the types below; ./l2 honours it.
 *
 * Who takes part: every switch, unless it is turned off on it. Any other
 * device that bridges (a switch with it off, an access point, a hub, a
 * device built with ports) is transparent: it floods the messages like any
 * frame, so the ports joined through it are on one shared segment. Routers,
 * firewalls, the Internet symbol, load balancers and end devices carry no
 * messages: a segment ends there. The messages are untagged, so VLANs do not
 * matter to the tree.
 *
 * Who wins: the lowest identity is the root of its connected part (priority,
 * then MAC, then place in the drawing). Every switch goes towards it the way
 * that costs least, and the cost of a port comes from the speed of its link.
 * On every segment one port carries the traffic; what is neither that nor
 * the way to the root of a switch is blocked.
 *
 * A loop that nobody can break, because spanning tree is off on every switch
 * of it, is a broadcast storm (see ./storms).
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { NetworkConnection, NetworkDevice } from '@/types';
import { BRIDGE_PRIORITY_DEFAULT } from '@/utils/bridgePriority';
import type { Topology } from './types';
import { boundInterface } from './interfaces';
import type { DeviceInterface } from './interfaces';
import { devicesById, forwardingRole, isSwitchLike } from './topology';
import { isDeviceDown, isLinkCut } from './failures';
import { interfaceOn } from './frames';
import { memoSlot, rememberedFor } from './memo';
import { findStorms } from './storms';

/** Which end of a cable: the one on `connection.source` or on `connection.target` */
export type CableEnd = 'source' | 'target';

/**
 * Role of a port of a switch that takes part:
 *  - root:       its way to the root switch
 *  - designated: carries the traffic of its segment towards the root
 *  - alternate:  blocked, another switch carries its segment
 *  - backup:     blocked, another port of the same switch carries its segment
 */
export type StpRole = 'root' | 'designated' | 'alternate' | 'backup';

export interface StpPort {
  connection: NetworkConnection;
  end: CableEnd;
  role: StpRole;
  /** 'blocked' for alternate and backup, 'forwarding' for the others */
  state: 'forwarding' | 'blocked';
  /** Cost of the port, from the speed of the link (20000 = 1 Gbps) */
  cost: number;
}

/** A switch that takes part */
export interface StpSwitch {
  device: NetworkDevice;
  priority: number;
  /** Undefined when the drawing gives it none: its place in the drawing decides */
  mac?: string;
  /** The root of its tree (itself, for the root) */
  root: NetworkDevice;
  /** Cost of its way to the root, 0 for the root */
  rootCost: number;
  /** Its root port; undefined for the root */
  rootPort?: StpPort;
  /** One per cable that is up, in the order of the cables in the drawing */
  ports: StpPort[];
}

/** A loop that no switch breaks: spanning tree is off on every switch of it */
export interface StpStorm {
  /** The devices of the loop, in drawing order */
  devices: NetworkDevice[];
  /** VLANs that go round it; undefined: every VLAN (no VLAN-aware switch in it) */
  vlans?: number[];
}

/** What a storm does to one VLAN of one bridge its broadcast reaches */
export interface StormHit {
  storm: StpStorm;
  /** Those of the VLANs of the storm whose broadcast gets there; undefined as in `storm` */
  vlans?: number[];
}

export interface SpanningTree {
  /** The switches that take part, by device id, in drawing order; not those that are down */
  switches: Map<string, StpSwitch>;
  /** The blocked ends, by connection id (a cable can be blocked at both) */
  blocked: Map<string, Set<CableEnd>>;
  storms: StpStorm[];
  /**
   * What the storms take down: by device id, then by VLAN — the VLAN of the
   * frame inside a VLAN-aware bridge, its tag inside another one (undefined:
   * untagged). See stormAt
   */
  stormed: Map<string, Map<number | undefined, StormHit>>;
}

/**
 * Does the device take part? A switch does, unless it is turned off on it.
 * (A kind that is a router or a firewall too, "Router switch", routes: it
 * carries no messages.)
 */
export function runsSpanningTree(device: NetworkDevice): boolean {
  return isSwitchLike(device) && device.stp?.enabled !== false && forwardingRole(device) === 'bridge';
}

const TREE = memoSlot('spanning tree');

/**
 * The spanning tree of a drawing with its failures. Worked out once per
 * topology while a memo is in force (see ./memo); not to be changed by the
 * caller.
 */
export function spanningTree(topo: Topology): SpanningTree {
  return rememberedFor(TREE, topo, '', () => settle(topo));
}

/** True when the end of the cable is blocked: it neither sends nor receives traffic */
export function isEndBlocked(tree: SpanningTree, connectionId: string, end: CableEnd): boolean {
  return tree.blocked.get(connectionId)?.has(end) ?? false;
}

/**
 * The port of a switch at one end of a cable. Undefined when the device
 * there does not take part, or when the cable is not up.
 */
export function stpPortAt(
  tree: SpanningTree,
  connection: NetworkConnection,
  end: CableEnd
): StpPort | undefined {
  return tree.switches
    .get(connection[end])
    ?.ports.find(port => port.connection.id === connection.id && port.end === end);
}

/** `port 7 on SW-2`; `the port of SW-2 towards SW-1` for an end not attached to a port */
export function endName(topo: Topology, connection: NetworkConnection, end: CableEnd): string {
  const byId = devicesById(topo);
  const device = byId.get(connection[end]);
  if (!device) return connection[end];
  const iface = boundInterface(connection, device, end);
  if (iface) return interfaceOn(iface, device);
  const other = byId.get(connection[end === 'source' ? 'target' : 'source']);
  return `the port of ${device.label} towards ${other?.label ?? 'nobody'}`;
}

/**
 * The ends of cables that carry traffic only because of the failures, by
 * connection id: blocked on the drawing with everything working, forwarding
 * now. Undefined without failures, and when there is none. Worked out once
 * per topology while a memo is in force.
 */
export function openedEnds(topo: Topology): Map<string, CableEnd> | undefined {
  if (!topo.failures) return undefined;
  return rememberedFor(OPENED, topo, '', () => {
    const intact = spanningTree({ devices: topo.devices, connections: topo.connections });
    if (intact.blocked.size === 0) return undefined;
    const now = spanningTree(topo);
    const opened = new Map<string, CableEnd>();
    for (const { ports } of now.switches.values()) {
      for (const { connection, end, state } of ports) {
        if (state === 'forwarding' && isEndBlocked(intact, connection.id, end)) opened.set(connection.id, end);
      }
    }
    return opened.size > 0 ? opened : undefined;
  });
}

const OPENED = memoSlot('ports the failures opened');

/** How the note about a port that the failures opened ends, whatever the port */
export const CONVERGENCE =
  'was blocked by spanning tree and is now open: on a real network this takes ' +
  'less than a second with RSTP, 30 to 50 seconds with classic STP';

/**
 * What stops a frame inside a bridge, if a storm does. `vlan` is the VLAN it
 * is in there, `tag` the one it carries through a bridge that is not
 * VLAN-aware.
 */
export function stormAt(
  tree: SpanningTree,
  deviceId: string,
  vlan: number | undefined,
  tag: number | undefined
): StormHit | undefined {
  return tree.stormed.get(deviceId)?.get(vlan ?? tag);
}

/**
 * `loop without spanning tree: broadcast storm in VLAN 10 on SW-1, SW-2` —
 * `vlans`: the ones to name, those of the storm when not given
 */
export function stormReason(storm: StpStorm, vlans: number[] | undefined = storm.vlans): string {
  const where = storm.devices.map(device => device.label).join(', ');
  const what =
    vlans === undefined || vlans.length === 0
      ? ''
      : vlans.length === 1
        ? ` in VLAN ${vlans[0]}`
        : ` in VLANs ${vlans.join(', ')}`;
  return `loop without spanning tree: broadcast storm${what} on ${where}`;
}

/* ── working it out ─────────────────────────────────────────────────────── */

interface LinkSpeed {
  /** In millions of bits per second */
  speed: number;
  cost: number;
}

/** Cost of a port by the speed of its link (802.1D-2004) */
const SPEEDS = new Map<string | undefined, LinkSpeed>([
  ['10M', { speed: 10, cost: 2_000_000 }],
  ['100M', { speed: 100, cost: 200_000 }],
  ['1G', { speed: 1_000, cost: 20_000 }],
  ['2.5G', { speed: 2_500, cost: 8_000 }],
  ['10G', { speed: 10_000, cost: 2_000 }],
]);

/** Cost of a link nobody set a speed on */
const DEFAULT_COST = 20_000;

/** The speed an interface is set to; undefined: none, or `auto` */
function setSpeed(iface: DeviceInterface | undefined): LinkSpeed | undefined {
  return SPEEDS.get(iface?.kind === 'port' ? iface.port.speed : iface?.nic.speed);
}

/** Cost of a link: the lower of the two speeds; `auto` follows the other end; both: 1 Gbps */
function linkCost(a: DeviceInterface | undefined, b: DeviceInterface | undefined): number {
  const [one, other] = [setSpeed(a), setSpeed(b)];
  if (one && other) return one.speed <= other.speed ? one.cost : other.cost;
  return (one ?? other)?.cost ?? DEFAULT_COST;
}

/** A MAC address as it is compared: twelve hexadecimal digits; undefined for anything else */
function macOf(device: NetworkDevice): string | undefined {
  const digits = (device.mac ?? '').replace(/[\s:.-]/g, '').toLowerCase();
  return /^[0-9a-f]{12}$/.test(digits) ? digits : undefined;
}

function priorityOf(device: NetworkDevice): number {
  const priority = device.stp?.priority;
  return typeof priority === 'number' && Number.isFinite(priority) ? priority : BRIDGE_PRIORITY_DEFAULT;
}

/** The switches that take part, lowest identity first */
function byIdentity(participants: NetworkDevice[]): NetworkDevice[] {
  const keyed = participants.map((device, place) => ({
    device,
    place,
    priority: priorityOf(device),
    mac: macOf(device),
  }));
  keyed.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.mac !== b.mac) {
      if (a.mac === undefined) return 1;
      if (b.mac === undefined) return -1;
      return a.mac < b.mac ? -1 : 1;
    }
    return a.place - b.place;
  });
  return keyed.map(entry => entry.device);
}

/** One end of a cable on a switch that takes part */
interface End {
  connection: NetworkConnection;
  /** Place of the cable in the drawing */
  cable: number;
  end: CableEnd;
  owner: Bridge;
  cost: number;
  /** Number of the port; Infinity when the end is not attached to one */
  port: number;
  segment: Segment;
}

/** A switch that takes part, while the tree is worked out */
interface Bridge {
  device: NetworkDevice;
  /** Its place by identity: the lowest wins */
  rank: number;
  ends: End[];
  root?: Bridge;
  rootCost: number;
  rootEnd?: End;
}

/** A shared segment: the ends joined by cables and transparent bridges */
interface Segment {
  ends: End[];
  designated?: End;
}

/** Which of two ends comes first by port id: the port number, then the order of the cables */
function portOrder(a: End, b: End): number {
  // (both can be without a port: Infinity - Infinity is not a number)
  return a.port === b.port ? a.cable - b.cable : a.port - b.port;
}

/** A cable that is up, with the interface at each of its ends */
export interface UpCable {
  connection: NetworkConnection;
  /** Place of the cable in the drawing */
  index: number;
  ends: Array<{ end: CableEnd; device: NetworkDevice; iface: DeviceInterface | undefined }>;
}

/** The cables that carry something: not cut, both devices up, no bound end disabled */
function upCables(topo: Topology, byId: Map<string, NetworkDevice>): UpCable[] {
  const cables: UpCable[] = [];
  topo.connections.forEach((connection, index) => {
    // (a cable from a device to itself is no cable to the engine: see buildAdjacency)
    if (connection.source === connection.target || isLinkCut(topo, connection.id)) return;
    const source = byId.get(connection.source);
    const target = byId.get(connection.target);
    if (!source || !target || isDeviceDown(topo, source.id) || isDeviceDown(topo, target.id)) return;
    const near = boundInterface(connection, source, 'source');
    const far = boundInterface(connection, target, 'target');
    if (near?.enabled === false || far?.enabled === false) return;
    cables.push({
      connection,
      index,
      ends: [
        { end: 'source', device: source, iface: near },
        { end: 'target', device: target, iface: far },
      ],
    });
  });
  return cables;
}

/** The ends of the switches that take part, each on its segment */
function layOut(cables: UpCable[], bridges: Map<string, Bridge>): Segment[] {
  const segments: Segment[] = [];
  const join = new Map<string, Segment>();
  /** Two segments turn out to be one */
  const merge = (kept: Segment, gone: Segment): void => {
    if (kept === gone) return;
    for (const end of gone.ends) end.segment = kept;
    kept.ends.push(...gone.ends);
    gone.ends = [];
    for (const [id, segment] of join) if (segment === gone) join.set(id, kept);
  };
  for (const { connection, index, ends } of cables) {
    let segment: Segment = { ends: [] };
    segments.push(segment);
    for (const { end, device, iface } of ends) {
      const owner = bridges.get(device.id);
      if (owner) {
        const entry: End = {
          connection,
          cable: index,
          end,
          owner,
          cost: linkCost(ends[0].iface, ends[1].iface),
          port: iface?.kind === 'port' ? iface.port.id : Infinity,
          segment,
        };
        owner.ends.push(entry);
        segment.ends.push(entry);
      } else if (forwardingRole(device) === 'bridge') {
        // A transparent bridge: what is on its other cables is on this segment
        const known = join.get(device.id);
        if (known) {
          merge(known, segment);
          segment = known;
        } else {
          join.set(device.id, segment);
        }
      }
    }
  }
  return segments.filter(segment => segment.ends.length > 0);
}

/** Root, root cost: the part of the drawing joined to `root`, nearest first */
function reachFrom(root: Bridge): void {
  const cost = new Map<Bridge, number>([[root, 0]]);
  const crossed = new Set<Segment>();
  while (cost.size > 0) {
    let nearest = root;
    let lowest = Infinity;
    for (const [bridge, value] of cost) {
      if (value < lowest) [nearest, lowest] = [bridge, value];
    }
    cost.delete(nearest);
    nearest.root = root;
    nearest.rootCost = lowest;
    for (const { segment } of nearest.ends) {
      // (the first to get to a segment is the one nearest to the root on it)
      if (crossed.has(segment)) continue;
      crossed.add(segment);
      for (const end of segment.ends) {
        if (end.owner.root) continue;
        const through = lowest + end.cost;
        if (through < (cost.get(end.owner) ?? Infinity)) cost.set(end.owner, through);
      }
    }
  }
}

/** Lowest (root cost of the switch, identity, port id): the port that carries the segment */
function designatedOf(segment: Segment): End {
  return segment.ends.reduce((best, end) => {
    const order =
      end.owner.rootCost - best.owner.rootCost || end.owner.rank - best.owner.rank || portOrder(end, best);
    return order < 0 ? end : best;
  });
}

/** Lowest (root cost through it, upstream switch, upstream port id, own port id); none on the root */
function rootEndOf(bridge: Bridge): End | undefined {
  let best: { end: End; upstream: End } | undefined;
  for (const end of bridge.ends) {
    const upstream = end.segment.designated;
    if (!upstream || upstream.owner === bridge) continue;
    if (best) {
      const order =
        upstream.owner.rootCost + end.cost - (best.upstream.owner.rootCost + best.end.cost) ||
        upstream.owner.rank - best.upstream.owner.rank ||
        portOrder(upstream, best.upstream) ||
        portOrder(end, best.end);
      if (order >= 0) continue;
    }
    best = { end, upstream };
  }
  return best?.end;
}

function roleOf(end: End): StpRole {
  if (end === end.owner.rootEnd) return 'root';
  if (end === end.segment.designated) return 'designated';
  return end.segment.designated?.owner === end.owner ? 'backup' : 'alternate';
}

function settle(topo: Topology): SpanningTree {
  const byId = devicesById(topo);
  const cables = upCables(topo, byId);

  const participants = topo.devices.filter(
    device => runsSpanningTree(device) && !isDeviceDown(topo, device.id)
  );
  const ranked = byIdentity(participants).map(
    (device, rank): Bridge => ({ device, rank, ends: [], rootCost: 0 })
  );
  const bridges = new Map(ranked.map(bridge => [bridge.device.id, bridge] as const));
  const segments = layOut(cables, bridges);

  // (lowest identity first: the first met of each connected part is its root)
  for (const bridge of ranked) if (!bridge.root) reachFrom(bridge);
  for (const segment of segments) segment.designated = designatedOf(segment);
  for (const bridge of ranked) bridge.rootEnd = rootEndOf(bridge);

  const switches = new Map<string, StpSwitch>();
  const blocked = new Map<string, Set<CableEnd>>();
  for (const device of participants) {
    const bridge = bridges.get(device.id);
    if (!bridge?.root) continue;
    const entry: StpSwitch = {
      device,
      priority: priorityOf(device),
      root: bridge.root.device,
      rootCost: bridge.rootCost,
      ports: [],
    };
    if (macOf(device) !== undefined) entry.mac = device.mac;
    for (const end of bridge.ends) {
      const role = roleOf(end);
      const state = role === 'alternate' || role === 'backup' ? 'blocked' : 'forwarding';
      const port: StpPort = { connection: end.connection, end: end.end, role, state, cost: end.cost };
      entry.ports.push(port);
      if (role === 'root') entry.rootPort = port;
      if (state === 'forwarding') continue;
      const ends = blocked.get(end.connection.id);
      if (ends) ends.add(end.end);
      else blocked.set(end.connection.id, new Set([end.end]));
    }
    switches.set(device.id, entry);
  }

  return { switches, blocked, ...findStorms(topo, cables.filter(({ connection }) => !blocked.has(connection.id))) };
}
