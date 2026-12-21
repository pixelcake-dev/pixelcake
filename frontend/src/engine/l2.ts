/**
 * Network Engine — Layer 2 delivery
 *
 * One step of a packet's journey: a device has decided which address the
 * packet goes to next (the destination itself, or a gateway) and this module
 * finds the device that answers for that address on the same network,
 * crossing whatever sits in between:
 *
 *  - switches and other bridges, VLAN by VLAN (see ./vlan)
 *  - routers and firewalls WITHOUT interface addresses: transparent, and a
 *    firewall still applies its policy between the two ports crossed
 *  - devices that are not simulated (Internet/Cloud symbol, load balancer):
 *    assumed to let the frame through, with a note; the symbol a packet is
 *    for takes it for an address beyond it, that nobody in the drawing has
 *
 * End devices and addressed routers never carry a frame for others.
 *
 * A router port with sub-interfaces (a router on a stick) takes a frame by
 * its VLAN tag: tagged with VLAN 10, it arrives on sub-interface 10 of the
 * port; untagged, on the port itself. What a sub-interface sends leaves the
 * port tagged with its VLAN, and the switch at the other end takes it as it
 * takes a frame from a trunk.
 *
 * The search is breadth first, in connection order, and takes the shortest
 * way that works. Between switches there is one: spanning tree (see ./stp)
 * blocks the ends of cables that would close a loop, and a blocked end
 * neither sends nor receives. A cable or port that is down is routed around
 * when the drawing offers another way, over a port that opens because of it.
 * The same goes for simulated failures (see ./failures): a cable that is cut
 * and a device that is down carry nothing. A loop that nothing breaks takes
 * its VLANs down: a bridge the storm gets to drops every frame in them.
 *
 * A blocked end is not a place where a frame is dropped, so it is never the
 * reason of a failure by itself. It is the reason only when the frame would
 * get through without the blocks (a VLAN cut off), and so is a storm.
 *
 * Whatever cannot be verified is accepted with a note instead of failing
 * silently or passing silently: a link end not attached to a port, a router
 * without interface addresses, an address that belongs to the outside world.
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { NetworkConnection, NetworkDevice, Port } from '@/types';
import { areSameNetwork, getNetworkAddress, isValidIP } from '@/utils/ipHelpers';
import type { Topology } from './types';
import { boundInterface, cabledInterface, hasSubInterfaces, listInterfaces, subInterfacesOf } from './interfaces';
import type { DeviceInterface } from './interfaces';
import { buildAdjacency, connectionsOf, devicesById, forwardingRole, isInternetLike, isPublicInternet } from './topology';
import { memoSlot, rememberedFor } from './memo';
import { hasInterfaceAddresses, ownedAddresses } from './addressing';
import { addressesMeet } from './conflicts';
import { evaluateFirewall } from './firewall';
import type { Packet } from './firewall';
import { isDeviceDown, isLinkCut, linkDownReason } from './failures';
import { enterBridge, interfaceOn, leave } from './frames';
import type { Frame } from './frames';
import { doesNat, isPrivateAddress, publications } from './nat';
import { CONVERGENCE, endName, openedEnds, spanningTree, stormAt, stormReason } from './stp';
import { DEFAULT_VLAN, isVlanAware } from './vlan';

/** One device reached by the search, with the way it was reached */
interface Node {
  device: NetworkDevice;
  prev?: Node;
  /** Cable the frame arrived by */
  link?: NetworkConnection;
  /** Interface of `device` on that cable (undefined: end not attached) */
  arrival?: DeviceInterface;
  /** Interface of the previous device on that cable */
  departure?: DeviceInterface;
  /** Frame as it arrived */
  frame: Frame;
  /** VLAN the frame is in while inside a VLAN-aware switch */
  vlan?: number;
  /** Notes about this device that also belong to the trace as a whole */
  notes: string[];
  /** Annotations shown on the hop only ("VLAN 10") */
  tags: string[];
  /** Notes about the PREVIOUS device that hold only on this way out of it */
  exitNotes: string[];
  /** "link A–B has no port binding…" for the cable arrived by */
  unbound?: string;
}

/**
 * The Internet does not carry a packet with a private address: which of its
 * two addresses was the private one
 */
export interface Unroutable {
  role: 'source' | 'destination';
  address: string;
}

/** A place where the frame was dropped */
interface Drop {
  /** The device that drops it: the last one of `node`'s path */
  node: Node;
  reason: string;
  /** The cable it was dropped on, or about to take */
  link?: NetworkConnection;
  /** Set when the Internet refused the packet for one of its addresses */
  unroutable?: Unroutable;
  /** True when a broadcast storm is what drops it */
  storm?: boolean;
  /** True when a firewall crossed on the way denies it */
  firewall?: boolean;
  /**
   * True when a router refuses the frame at its own interface, as it
   * arrives: the port of an addressed router switched off, no sub-interface
   * for the VLAN of the frame or one switched off, no address for untagged
   * traffic; or, at the router that has the address the frame is for,
   * tagged traffic on a port with no sub-interface, a VLAN mismatch
   */
  refused?: boolean;
}

/** A device crossed on the way, with what to say about it */
export interface L2Hop {
  device: NetworkDevice;
  notes: string[];
  /** Cable the frame reached the device by */
  link?: NetworkConnection;
}

/** Who is sending, for the wording of failures */
export interface L2Sender {
  /** Address the frame is sent from */
  ip: string;
  mask: string;
  /** "PC-1 uses gateway 192.168.10.1" — how the sender came to want the address */
  uses: string;
}

export interface L2Request {
  topo: Topology;
  from: NetworkDevice;
  /**
   * Interface the frame leaves by. Undefined for a device addressed at device
   * level, or one that does not choose (assumed forwarding): any cable. A
   * sub-interface sends over the cables of its port, tagged with its VLAN.
   */
  egress?: DeviceInterface;
  /** Address to find */
  wantIp: string;
  /**
   * `deliver`: the address is the packet's destination, on `target`.
   * `next-hop`: it is a gateway; what cannot be verified is accepted with a note.
   */
  purpose: 'deliver' | 'next-hop';
  /** The device the packet is finally for */
  target: NetworkDevice;
  packet: Packet;
  sender: L2Sender;
}

export interface L2Success {
  ok: true;
  /** Device that takes the frame */
  device: NetworkDevice;
  /** Cable the frame reached it by */
  link?: NetworkConnection;
  /**
   * Its interface on the cable the frame arrived by (undefined: end not
   * attached); on a router port with sub-interfaces, the one the VLAN tag of
   * the frame picks
   */
  arrival?: DeviceInterface;
  /** Interface of the sender the frame left by (undefined: end not attached) */
  departure?: DeviceInterface;
  /** Devices crossed in between, in order */
  transit: L2Hop[];
  /** Notes for the trace as a whole, in order */
  notes: string[];
  /**
   * How the device was chosen: it owns the address, or it was accepted
   * without proof (see the header), or — assumed forwarding only — it is the
   * router the frame is handed to.
   */
  match: 'address' | 'unverified' | 'handover';
}

export interface L2Failure {
  ok: false;
  reason: string;
  /**
   * Devices the frame went through after the sender; the last one is where
   * it is dropped. Empty when it never leaves the sender.
   */
  path: L2Hop[];
  notes: string[];
  /** Set when the Internet refused the packet for one of its addresses */
  unroutable?: Unroutable;
  /**
   * Set when nobody tells the sender of the packet about the drop: a
   * firewall on the way denied it, a broadcast storm took it, or the
   * Internet refused it for a private address (see TraceResult.icmpFrom)
   */
  silent?: SilentDrop;
  /**
   * Set when the router the frame reached refused it at its own interface
   * (a port switched off, no sub-interface for the VLAN of the frame or one
   * switched off, no address for untagged traffic, tagged traffic on a port
   * with no sub-interface, a VLAN mismatch at the router), or when a router
   * sits between a device and one it takes for a neighbour (a router does
   * not pass traffic within one network): it never took the packet, as if
   * it were down, and to the device that sent it nobody answered on its own
   * network
   */
  refused?: boolean;
  /**
   * Set when no cable at all leaves the interface the frame is sent from:
   * to its device, that interface is down, as one whose cables are cut
   */
  uncabled?: boolean;
}

/** A drop nobody reports: by a firewall, in a broadcast storm, by the Internet */
export type SilentDrop = 'firewall' | 'storm' | 'unroutable';

/**
 * What keeps a broadcast off a listener it is for (see broadcastHeldBack),
 * with what it takes to say it in any language: a storm, by the devices of
 * its loop and the VLANs it takes down there (undefined: every VLAN); or
 * the end of a cable that spanning tree blocks on the only way there, by
 * the device it is on and its interface, or the device at the other end of
 * the cable when the end is attached to none, with the VLAN that does not
 * get through (undefined: the traffic, whatever its VLAN)
 */
export type HeldBack =
  | { by: 'storm'; devices: string[]; vlans?: number[] }
  | { by: 'spanning-tree'; device: string; iface?: DeviceInterface; towards?: string; vlan?: number };

export type L2Result = L2Success | L2Failure;

/** Everything one search found out */
interface WalkOutcome {
  found?: Node;
  /** Addressed routers reached that do not answer for the address */
  routers: Node[];
  /** End devices reached that do not answer for the address */
  hosts: Node[];
  /** Devices that would be accepted as gateway without proof, in search order */
  candidates: Array<{ node: Node; note: string }>;
  drops: Drop[];
  /** Device ids reached, sender included */
  reached: Set<string>;
  /** True when a blocked end kept the frame off a cable */
  heldBack: boolean;
}

function nodePath(node: Node): Node[] {
  const path: Node[] = [];
  for (let current: Node | undefined = node; current; current = current.prev) path.unshift(current);
  return path;
}

/** The VLANs a device that is not a bridge declares for itself */
function declaredVlans(device: NetworkDevice): number[] {
  return forwardingRole(device) === 'bridge' ? [] : (device.vlan ?? []);
}

/** True when the interface takes and sends frames by their VLAN tag: a sub-interface, or a port that has some */
function sortsByTag(device: NetworkDevice, iface: DeviceInterface | undefined): boolean {
  return iface?.kind === 'sub' || (iface?.kind === 'port' && hasSubInterfaces(device, iface.port));
}

/**
 * The VLANs the sender declares for the frame (see declaredVlans). None when
 * it sends from a port with sub-interfaces, or from one of them: the frame is
 * untagged, or tagged with the VLAN of the sub-interface, and that is all.
 */
function senderVlansOf(request: L2Request): number[] {
  return sortsByTag(request.from, request.egress) ? [] : declaredVlans(request.from);
}

/** The frame as the sender puts it on the cable: tagged when a sub-interface sends it */
function startFrame(request: L2Request): Frame {
  const { from, egress } = request;
  if (egress?.kind !== 'sub') return { crossedAware: false };
  return { crossedAware: false, tag: egress.vlan, taggedBy: interfaceOn(cabledInterface(egress), from) };
}

/**
 * The VLAN an untagged frame stands for at a port with sub-interfaces, when
 * nothing VLAN-aware handled it and its sender declares VLANs at device
 * level (the way a router was put in a VLAN before sub-interfaces): one of
 * those VLANs that has a sub-interface there, as a switch trunk would take
 * it (see enterBridge), and the one whose network holds `wantIp` first.
 * Undefined when there is none: the frame is untagged.
 */
function declaredTag(
  router: NetworkDevice,
  port: Port,
  frame: Frame,
  declared: readonly number[],
  wantIp: string
): number | undefined {
  if (frame.crossedAware || declared.length === 0) return undefined;
  const subs = subInterfacesOf(router, port).filter(sub => declared.includes(sub.vlan));
  if (subs.length === 0) return undefined;
  const holding = isValidIP(wantIp)
    ? subs.find(sub => isValidIP(sub.ip) && areSameNetwork(sub.ip, wantIp, sub.subnet || '255.255.255.0'))
    : undefined;
  return (holding ?? subs[0]).vlan;
}

/**
 * The interface of an addressed router a frame arrives on by the port `far`,
 * or the reason the router drops it. On a port with sub-interfaces the VLAN
 * tag decides: tagged, the sub-interface of that VLAN; untagged, the port
 * itself, whose address is the untagged network (unless its sender declares
 * the VLAN of a sub-interface: see declaredTag). Any other port, or an end
 * not attached (undefined), is the arrival as it is.
 */
function routerArrival(
  router: NetworkDevice,
  far: DeviceInterface | undefined,
  frame: Frame,
  declared: readonly number[],
  wantIp: string
): { arrival: DeviceInterface | undefined } | { reason: string } {
  if (far?.kind !== 'port' || !hasSubInterfaces(router, far.port)) return { arrival: far };
  const tag = frame.tag ?? declaredTag(router, far.port, frame, declared, wantIp);
  if (tag === undefined) {
    if (far.ip === '') return { reason: `${interfaceOn(far, router)} has no address for untagged traffic` };
    return { arrival: far };
  }
  const sub = subInterfacesOf(router, far.port).find(candidate => candidate.vlan === tag);
  if (!sub) return { reason: `${router.label} has no sub-interface for VLAN ${tag} on ${far.label}` };
  if (!sub.enabled) return { reason: `${interfaceOn(sub, router)} is disabled` };
  return { arrival: sub };
}

/** A router or firewall whose ports carry no address: it cannot route, it lets frames through */
function isTransparentRouter(device: NetworkDevice): boolean {
  return forwardingRole(device) === 'router' && !hasInterfaceAddresses(device);
}

/**
 * Why a device that answers for the address still does not get the frame,
 * VLAN-wise. Undefined when it does.
 */
function endpointVlanProblem(node: Node, senderVlans: number[], sender: NetworkDevice): string | undefined {
  const endpoint = node.device;
  // A port with sub-interfaces took the frame by its tag already (see
  // routerArrival). With the end not attached the port is not known: on a
  // router that has sub-interfaces it may be one of those, as for any rule
  // that cannot be verified
  if (sortsByTag(endpoint, node.arrival)) return undefined;
  if (!node.arrival && (endpoint.ports ?? []).some(port => hasSubInterfaces(endpoint, port))) return undefined;
  const declared = declaredVlans(endpoint);
  const { frame } = node;

  if (frame.tag !== undefined) {
    if (declared.includes(frame.tag)) return undefined;
    const trunk = frame.taggedBy ? ` (${frame.taggedBy} is a trunk)` : '';
    return (
      `${endpoint.label} receives traffic tagged VLAN ${frame.tag}${trunk} ` +
      `and does not expect a tag`
    );
  }
  if (frame.accessVlan !== undefined) {
    if (declared.length === 0 || declared.includes(frame.accessVlan)) return undefined;
    return `VLAN mismatch: ${endpoint.label} is in VLAN [${declared.join(',')}] but ${frame.accessPort}`;
  }
  if (
    !frame.crossedAware &&
    senderVlans.length > 0 &&
    declared.length > 0 &&
    !senderVlans.some(vlan => declared.includes(vlan))
  ) {
    return (
      `VLAN mismatch: ${sender.label} is in VLAN [${senderVlans.join(',')}], ` +
      `${endpoint.label} in VLAN [${declared.join(',')}]`
    );
  }
  return undefined;
}

/** "link A–B has no port binding…" when an end of the cable cannot be gated by its interface */
function unboundNote(
  device: NetworkDevice,
  near: DeviceInterface | undefined,
  next: NetworkDevice,
  far: DeviceInterface | undefined
): string | undefined {
  // A device with no ports/NICs at all has no per-interface rule to skip
  const nearMissing = !near && (!far || listInterfaces(device).length > 0);
  const farMissing = !far && (!near || listInterfaces(next).length > 0);
  if (!nearMissing && !farMissing) return undefined;
  const where = nearMissing && farMissing ? '' : ` on ${(nearMissing ? device : next).label}`;
  return `link ${device.label}–${next.label} has no port binding${where}: per-port rules skipped`;
}

/** The cables a frame from `from` may start on (connection ids) */
function startLinks(request: L2Request): Set<string> {
  const { topo, from, egress } = request;
  const own = connectionsOf(topo, from.id);
  if (!egress) return new Set(own.map(c => c.id));

  // (a sub-interface sends over the cables of its port)
  const key = cabledInterface(egress).key;
  const bound = own.filter(c => boundInterface(c, from)?.key === key);
  if (bound.length > 0) return new Set(bound.map(c => c.id));
  // Nothing is attached to that interface: the frame can only be on a cable
  // whose end on this device is not attached to any interface
  return new Set(own.filter(c => boundInterface(c, from) === undefined).map(c => c.id));
}

/**
 * Breadth-first search for the device that answers for `wantIp`. `without`:
 * as if spanning tree blocked nothing, or no storm did any harm, to tell
 * whether one of them is what stops the frame.
 */
function walk(request: L2Request, without?: 'blocks' | 'storms'): WalkOutcome {
  const { topo, from, wantIp, packet } = request;
  const byId = devicesById(topo);
  const adjacency = buildAdjacency(topo);
  const tree = spanningTree(topo);
  const blocked = without === 'blocks' || tree.blocked.size === 0 ? undefined : tree.blocked;
  const stormy = without !== 'storms' && tree.stormed.size > 0;
  const allowedStart = startLinks(request);
  const senderVlans = senderVlansOf(request);

  const outcome: WalkOutcome = {
    routers: [],
    hosts: [],
    candidates: [],
    drops: [],
    reached: new Set([from.id]),
    heldBack: false,
  };

  const start: Node = { device: from, frame: startFrame(request), notes: [], tags: [], exitNotes: [] };
  // A VLAN-aware switch speaks for itself from its management VLAN
  if (forwardingRole(from) === 'bridge' && isVlanAware(from)) start.vlan = DEFAULT_VLAN;
  // A bridge in a storm gets nothing out either
  const ownStorm = stormy ? stormAt(tree, from.id, start.vlan, undefined) : undefined;
  if (ownStorm) {
    outcome.drops.push({ node: start, reason: stormReason(ownStorm.storm, ownStorm.vlans), storm: true });
    return outcome;
  }

  const queue: Node[] = [start];
  const seen = new Set<string>();
  const stateKey = (node: Node) => `${node.device.id}|${node.vlan ?? ''}|${node.frame.tag ?? ''}`;
  seen.add(stateKey(start));

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    const { device } = node;

    for (const { neighborId, connection } of adjacency.get(device.id) ?? []) {
      if (node.link?.id === connection.id) continue; // never back down the same cable
      if (node === start && !allowedStart.has(connection.id)) continue;
      const next = byId.get(neighborId);
      if (!next) continue;

      // ── spanning tree: nothing goes over a cable blocked at either end ──
      if (blocked?.has(connection.id)) {
        outcome.heldBack = true;
        continue;
      }

      const drop = (at: Node, reason: string, more: Pick<Drop, 'unroutable' | 'refused'> = {}) =>
        outcome.drops.push({ node: at, reason, link: connection, ...more });

      // ── simulated failures: a cut cable, a device that is down ──────────
      const broken = linkDownReason(topo, connection, device, next);
      if (broken !== undefined) {
        drop(node, broken);
        continue;
      }

      // ── leaving `device` ────────────────────────────────────────────────
      const near = boundInterface(connection, device);
      if (near && !near.enabled) {
        drop(node, `${interfaceOn(near, device)} is disabled`);
        continue;
      }
      const left = leave(node, near);
      if ('reason' in left) {
        drop(node, left.reason);
        continue;
      }
      const exitNotes: string[] = [];
      if (node !== start && isTransparentRouter(device)) {
        const verdict = evaluateFirewall(device, node.arrival, near, packet);
        if (verdict) {
          if (!verdict.allowed) {
            outcome.drops.push({ node, reason: verdict.text, link: connection, firewall: true });
            continue;
          }
          exitNotes.push(verdict.text, ...verdict.skipped);
        }
      }

      // ── arriving at `next` ──────────────────────────────────────────────
      const far = boundInterface(connection, next);
      const child: Node = {
        device: next,
        prev: node,
        link: connection,
        arrival: far,
        // (what a sub-interface sends leaves by it, over the cable of its port)
        departure: node === start && request.egress?.kind === 'sub' ? request.egress : near,
        frame: left.frame,
        notes: [],
        tags: [],
        exitNotes,
        unbound: unboundNote(device, near, next, far),
      };
      outcome.reached.add(next.id);
      const role = forwardingRole(next);
      if (far && !far.enabled) {
        const refused = role === 'router' && hasInterfaceAddresses(next);
        drop(child, `${interfaceOn(far, next)} is disabled`, refused ? { refused } : {});
        continue;
      }

      const enqueue = (entry: Node) => {
        const key = stateKey(entry);
        if (seen.has(key)) return;
        seen.add(key);
        queue.push(entry);
      };
      /**
       * Take the frame if the VLAN allows it; true when the search is over.
       * `router`: the device is a router, which refuses at its own interface
       * a frame of a VLAN it is not set up for (see Drop.refused)
       */
      const answer = (router = false): boolean => {
        const problem = endpointVlanProblem(child, senderVlans, from);
        if (problem) {
          drop(child, problem, router ? { refused: true } : {});
          return false;
        }
        outcome.found = child;
        return true;
      };

      if (role === 'bridge') {
        const entered = enterBridge(
          next,
          far,
          child.frame,
          device,
          node === start ? senderVlans : [],
          senderVlans
        );
        if ('reason' in entered) {
          drop(child, entered.reason);
          continue;
        }
        for (const vlan of entered.vlans) {
          const inside: Node = {
            ...child,
            vlan,
            notes: [...entered.notes],
            tags: vlan === undefined ? [] : [`VLAN ${vlan}`],
          };
          const storm = stormy ? stormAt(tree, next.id, vlan, child.frame.tag) : undefined;
          if (storm) {
            outcome.drops.push({
              node: inside,
              reason: stormReason(storm.storm, storm.vlans),
              link: connection,
              storm: true,
            });
            continue;
          }
          // The switch's own (management) address lives in the default VLAN
          if (next.ip === wantIp) {
            if (vlan === undefined || vlan === DEFAULT_VLAN) {
              outcome.found = inside;
              return outcome;
            }
            drop(
              inside,
              `${next.label} answers on ${wantIp} in VLAN ${DEFAULT_VLAN} only: ` +
                `the traffic reaches it in VLAN ${vlan}`
            );
          }
          enqueue(inside);
        }
        continue;
      }

      if (role === 'router' && hasInterfaceAddresses(next)) {
        // On a port with sub-interfaces the VLAN tag says which one the frame arrives on
        const entry = routerArrival(next, far, child.frame, senderVlans, wantIp);
        if ('reason' in entry) {
          drop(child, entry.reason, { refused: true });
          continue;
        }
        child.arrival = entry.arrival;
        const owns = entry.arrival ? entry.arrival.ip === wantIp : ownedAddresses(next).includes(wantIp);
        if (owns) {
          if (answer(true)) return outcome;
          continue;
        }
        outcome.routers.push(child);
        if (!far) {
          outcome.candidates.push({
            node: child,
            note: `link ${device.label}–${next.label} has no port binding on ${next.label}: gateway not verified`,
          });
        }
        continue;
      }

      if (role === 'router') {
        // No interface addresses: answers on its device-level address, lets the rest through
        if (next.ip === wantIp) {
          if (answer(true)) return outcome;
          continue;
        }
        outcome.candidates.push({
          node: child,
          note: `${next.label} has no interface addresses: gateway and routing not verified`,
        });
        enqueue(child);
        continue;
      }

      const ownsHere = far?.ip ? far.ip === wantIp : ownedAddresses(next).includes(wantIp);
      if (ownsHere) {
        if (answer()) return outcome;
        continue;
      }
      if (role === 'passthrough') {
        // The Internet carries public addresses only
        const refused = isPublicInternet(next) ? privateAddressProblem(request, next) : undefined;
        if (refused) {
          drop(child, refused.reason, { unroutable: refused.unroutable });
          continue;
        }
        // An address beyond the symbol the packet is for (the mailbox of a
        // cloud provider, see ./flows): the symbol takes it
        if (takenBeyond(request, next)) {
          child.notes.push(`${wantIp} is not in the drawing: ${next.label} assumed to take the traffic`);
          outcome.found = child;
          return outcome;
        }
        if (isInternetLike(next)) {
          outcome.candidates.push({
            node: child,
            note: `${wantIp} is not in the drawing: ${next.label} assumed to take the traffic`,
          });
        }
        child.notes.push(`${next.label} is not simulated: traffic assumed to pass`);
        enqueue(child);
        continue;
      }
      outcome.hosts.push(child);
    }
  }
  return outcome;
}

/** Why the Internet refuses a packet, and which of its addresses it refuses it for */
export interface InternetRefusal {
  reason: string;
  unroutable: Unroutable;
}

/**
 * Why the Internet does not carry a packet to its destination: it is a
 * private address, said with the way in when there is one. Undefined when
 * the destination is public. The same on the way into the symbol and on the
 * way out of it (see ./trace), whoever sent the packet. With the device the
 * packet is for, the way in is one published by a device that meets it over
 * the address (two sites may use the same private addresses: see
 * addressesMeet), never one of another site.
 */
export function privateDestination(
  topo: Topology,
  internet: NetworkDevice,
  packet: Packet,
  target?: NetworkDevice
): InternetRefusal | undefined {
  const ip = packet.destinationIp;
  if (!isPrivateAddress(ip)) return undefined;
  const found = publications(topo, ip, packet.service);
  const meet = target && found.length > 0 ? addressesMeet(topo) : undefined;
  const published = meet && target ? found.find(publication => meet(publication.device.id, target.id, ip)) : found[0];
  const way = published
    ? `is reached from outside at ${published.address}, where ${published.device.label} ` +
      `publishes it (port forward ${published.number})`
    : `is not reachable from outside: no port forward publishes it for ${packet.service}`;
  return {
    reason: `${internet.label} does not carry private addresses: ${packet.destinationIp} ${way}`,
    unroutable: { role: 'destination', address: packet.destinationIp },
  };
}

/**
 * Why the Internet does not take the packet: its destination, or its source,
 * is a private address. Undefined when both are public.
 */
function privateAddressProblem(
  request: L2Request,
  internet: NetworkDevice
): InternetRefusal | undefined {
  const { topo, from, egress, packet } = request;
  const lead = `${internet.label} does not carry private addresses`;

  const toPrivate = privateDestination(topo, internet, packet, request.target);
  if (toPrivate) return toPrivate;
  if (isPrivateAddress(packet.sourceIp)) {
    // The device that sends it out is the one that should have translated it
    const where =
      forwardingRole(from) === 'router' && egress
        ? doesNat(egress)
          ? `NAT on ${interfaceOn(egress, from)} did not translate it`
          : `NAT is off on ${interfaceOn(egress, from)}`
        : `nothing between ${from.label} and ${internet.label} translates it (NAT)`;
    return {
      reason: `${lead}: ${packet.sourceIp} has to be translated before it goes out, and ${where}`,
      unroutable: { role: 'source', address: packet.sourceIp },
    };
  }
  return undefined;
}

/**
 * True when an Internet or Cloud symbol takes the packet for an address
 * beyond it: the symbol is the device the packet is for, and nobody in the
 * drawing has its destination. The outside world is not simulated: what is
 * past the symbol is assumed to be there.
 */
function takenBeyond(request: L2Request, symbol: NetworkDevice): boolean {
  const { topo, target, wantIp, purpose, packet } = request;
  return (
    purpose === 'deliver' &&
    symbol.id === target.id &&
    isInternetLike(symbol) &&
    wantIp === packet.destinationIp &&
    !topo.devices.some(device => ownedAddresses(device).includes(wantIp))
  );
}

/** Hops and notes of the way to `node`, sender excluded */
function describePath(topo: Topology, node: Node): { hops: L2Hop[]; notes: string[] } {
  const path = nodePath(node);
  const hops: L2Hop[] = [];
  const notes: string[] = [];
  const opened = openedEnds(topo);
  for (let i = 1; i < path.length; i++) {
    const current = path[i];
    if (current.unbound) notes.push(current.unbound);
    // A port that the failures opened carries the frame: on a real network
    // the tree takes its time to settle
    const end = current.link && opened?.get(current.link.id);
    if (current.link && end) notes.push(`${endName(topo, current.link, end)} ${CONVERGENCE}`);
    // What the previous device decided on this way out belongs to its hop
    if (i > 1) hops[hops.length - 1].notes.push(...current.exitNotes);
    notes.push(...current.exitNotes, ...current.notes);
    hops.push({
      device: current.device,
      notes: [...current.tags, ...current.notes],
      link: current.link,
    });
  }
  return { hops, notes };
}

function success(
  topo: Topology,
  node: Node,
  match: L2Success['match'],
  leadNotes: string[] = []
): L2Success {
  const path = nodePath(node);
  const { hops, notes } = describePath(topo, node);
  return {
    ok: true,
    device: node.device,
    link: node.link,
    arrival: node.arrival,
    departure: path[1]?.departure,
    transit: hops.slice(0, -1),
    notes: [...leadNotes, ...notes],
    match,
  };
}

function failure(
  topo: Topology,
  reason: string,
  node: Node | undefined,
  unroutable?: Unroutable,
  silent?: SilentDrop
): L2Failure {
  const { hops, notes } = node ? describePath(topo, node) : { hops: [], notes: [] };
  const result: L2Failure = { ok: false, reason, path: hops, notes };
  if (unroutable) result.unroutable = unroutable;
  if (silent) result.silent = silent;
  return result;
}

/** The failure a drop found by the search ends in */
function dropFailure(topo: Topology, drop: Drop): L2Failure {
  const silent: SilentDrop | undefined = drop.storm
    ? 'storm'
    : drop.unroutable
      ? 'unroutable'
      : drop.firewall
        ? 'firewall'
        : undefined;
  const result = failure(topo, drop.reason, drop.node, drop.unroutable, silent);
  if (drop.refused) result.refused = true;
  return result;
}

/**
 * Shortest physical way from the sender to `targetId`, as device ids (sender
 * first), not over a cable that spanning tree blocks (no frame was ever to
 * take it). Over cables and devices that work, when they lead there and what
 * they cross on the way carries frames (see carriesFrames): the frame went
 * that way, and what dropped it is on it. Else over any cable, also one that
 * is broken: the failure is the reason.
 */
function physicalRoute(request: L2Request, targetId: string): string[] | undefined {
  const working = routeOver(request, targetId, true);
  const byId = devicesById(request.topo);
  const crossable = (id: string) => {
    const device = byId.get(id);
    return device !== undefined && carriesFrames(device);
  };
  if (working && working.slice(1, -1).every(crossable)) return working;
  return routeOver(request, targetId, false);
}

/**
 * True when a device passes a frame on to others: a bridge, a symbol that
 * is not simulated, a router or firewall without interface addresses. An
 * end device and an addressed router never do (see the header)
 */
function carriesFrames(device: NetworkDevice): boolean {
  const role = forwardingRole(device);
  return role === 'bridge' || role === 'passthrough' || isTransparentRouter(device);
}

function routeOver(request: L2Request, targetId: string, workingOnly: boolean): string[] | undefined {
  const { topo, from } = request;
  const adjacency = buildAdjacency(topo);
  const { blocked } = spanningTree(topo);
  const allowedStart = startLinks(request);
  const parents = new Map<string, string>();
  const visited = new Set([from.id]);
  const queue = [from.id];
  for (let head = 0; head < queue.length; head++) {
    const currentId = queue[head];
    for (const { neighborId, connection } of adjacency.get(currentId) ?? []) {
      if (currentId === from.id && !allowedStart.has(connection.id)) continue;
      if (visited.has(neighborId) || blocked.has(connection.id)) continue;
      if (workingOnly && (isLinkCut(topo, connection.id) || isDeviceDown(topo, neighborId))) continue;
      visited.add(neighborId);
      parents.set(neighborId, currentId);
      if (neighborId === targetId) {
        const route = [targetId];
        while (route[0] !== from.id) route.unshift(parents.get(route[0]) as string);
        return route;
      }
      queue.push(neighborId);
    }
  }
  return undefined;
}

/**
 * The entry of `items` that happened earliest along `route`, counting only
 * what happened on a cable of the route itself (a drop on a side branch says
 * nothing about the way to the destination). Between entries on the same
 * stretch — parallel cables — the first one `prefer` picks, else the first.
 * An entry on a cable of a stretch that the frame crossed by another of its
 * cables (one of `crossed`, the cables it went along and on from) does not
 * count: the frame got past it.
 */
function firstOnRoute<T>(
  items: T[],
  linkOf: (item: T) => NetworkConnection | undefined,
  route: string[] | undefined,
  prefer: (item: T) => boolean = () => false,
  crossed: ReadonlySet<NetworkConnection> = new Set()
): T | undefined {
  if (!route) return undefined;
  /** Position of the cable along the route, -1 when it is not part of it */
  const stretch = (link: NetworkConnection | undefined): number => {
    if (!link) return -1;
    for (let i = 0; i + 1 < route.length; i++) {
      const [a, b] = [route[i], route[i + 1]];
      if ((link.source === a && link.target === b) || (link.source === b && link.target === a)) {
        return i;
      }
    }
    return -1;
  };

  /** The stretches the frame crossed, with the cables it crossed them by */
  const crossedBy = new Map<number, Set<string>>();
  for (const link of crossed) {
    const index = stretch(link);
    if (index >= 0) crossedBy.set(index, (crossedBy.get(index) ?? new Set()).add(link.id));
  }

  let best: T | undefined;
  let bestIndex = Infinity;
  for (const item of items) {
    const link = linkOf(item);
    const index = stretch(link);
    if (index < 0 || index > bestIndex) continue;
    if ([...(crossedBy.get(index) ?? [])].some(id => id !== link?.id)) continue;
    if (index < bestIndex || (best !== undefined && !prefer(best) && prefer(item))) {
      best = item;
      bestIndex = index;
    }
  }
  return best;
}

/** Why a gateway address is not the one of the router interface the frame reached */
function gatewayMismatch(request: L2Request, router: Node): string {
  const { sender } = request;
  const arrival = router.arrival;
  const where = arrival ? `${router.device.label} ${arrival.label}` : router.device.label;
  if (!arrival?.ip) return `${sender.uses}, but ${where} on its link has no IP address`;
  if (!isValidIP(sender.ip) || !areSameNetwork(arrival.ip, sender.ip, sender.mask)) {
    const network = getNetworkAddress(sender.ip, sender.mask);
    return `${sender.uses}, but ${where} is ${arrival.ip}, outside its network ${network}`;
  }
  return `${sender.uses}, but ${where} on its network is ${arrival.ip}`;
}

/** What a kind of question settles for when a search found nobody who has the address */
type Settle = (outcome: WalkOutcome) => Node | undefined;

/**
 * What keeps the frame from getting through, when it is a storm or spanning
 * tree: without it, the search finds the device that answers, or somebody to
 * settle for where now there is nobody. Undefined when neither is the reason.
 */
function heldBack(request: L2Request, outcome: WalkOutcome, settle: Settle = () => undefined): L2Failure | undefined {
  const { topo } = request;
  const settled = settle(outcome) !== undefined;
  const otherwise = (without: 'blocks' | 'storms'): Node | undefined => {
    const free = walk(request, without);
    return free.found ?? (settled ? undefined : settle(free));
  };

  if (outcome.drops.some(drop => drop.storm)) {
    const node = otherwise('storms');
    const hit = node && stormOn(topo, node);
    if (hit) return failure(topo, hit.reason, hit.node, undefined, 'storm');
  }
  if (outcome.heldBack) {
    const node = otherwise('blocks');
    const cut = node && blockOn(request, node);
    if (cut) return failure(topo, cut.reason, cut.node);
  }
  return undefined;
}

/** What holds the frame back, where it drops, and why in English */
type Hold = { reason: string; node: Node; held: HeldBack };

/** The first storm on the way to `node`, and where it drops the frame */
function stormOn(topo: Topology, node: Node): Hold | undefined {
  const tree = spanningTree(topo);
  for (const step of nodePath(node)) {
    const hit = stormAt(tree, step.device.id, step.vlan, step.frame.tag);
    if (!hit) continue;
    const vlans = hit.vlans ?? hit.storm.vlans;
    const devices = hit.storm.devices.map(device => device.label);
    return {
      reason: stormReason(hit.storm, hit.vlans),
      node: step,
      held: { by: 'storm', devices, ...(vlans ? { vlans } : {}) },
    };
  }
  return undefined;
}

/**
 * The first blocked end on the way to `node`, named with the VLAN the frame
 * is in there, and where the frame stops: at the device before the cable
 * when that is the blocked end, else at the one after it
 */
function blockOn(request: L2Request, node: Node): Hold | undefined {
  const { topo } = request;
  const { blocked } = spanningTree(topo);
  for (const step of nodePath(node)) {
    const { link, prev } = step;
    const ends = link && blocked.get(link.id);
    if (!link || !prev || !ends) continue;
    const near = link.source === prev.device.id ? 'source' : 'target';
    const far = near === 'source' ? 'target' : 'source';
    const end = ends.has(near) ? near : far;

    const { frame } = step;
    const declared = frame.crossedAware ? [] : senderVlansOf(request);
    const vlan =
      prev.vlan ?? frame.tag ?? frame.accessVlan ?? (declared.length === 1 ? declared[0] : undefined);
    const what = vlan === undefined ? 'the traffic does' : `VLAN ${vlan} does`;
    const [owner, other] = end === near ? [prev.device, step.device] : [step.device, prev.device];
    const iface = boundInterface(link, owner, end);
    return {
      reason:
        `${what} not get through: ${endName(topo, link, end)}, on the only way that carries it, ` +
        `is blocked by spanning tree`,
      node: end === near ? prev : step,
      held: {
        by: 'spanning-tree',
        device: owner.label,
        ...(iface ? { iface } : { towards: other.label }),
        ...(vlan !== undefined ? { vlan } : {}),
      },
    };
  }
  return undefined;
}

/** Turn a search that found nobody into the most useful explanation */
function explain(request: L2Request, outcome: WalkOutcome): L2Failure {
  const { topo, from, wantIp, purpose, target, sender } = request;
  const arrivalLink = (node: Node) => node.link;

  // Who should have answered, and the way there on the drawing. (Two sites
  // may use the same private address: the owner of a next hop is one `from`
  // meets over it, see addressesMeet, else the first drawn)
  const owners =
    purpose === 'deliver' ? [] : topo.devices.filter(d => d.id !== from.id && ownedAddresses(d).includes(wantIp));
  const meet = owners.length > 1 ? addressesMeet(topo) : undefined;
  const owner =
    purpose === 'deliver' ? target : (owners.find(d => meet?.(from.id, d.id, wantIp)) ?? owners[0]);
  const route = owner ? physicalRoute(request, owner.id) : undefined;
  // The cables plugged into the interface that carries the address (for a
  // sub-interface, those of its port)
  const ownerKeys = new Set(
    owner ? listInterfaces(owner).filter(iface => iface.ip === wantIp).map(iface => cabledInterface(iface).key) : []
  );
  const ownerLinks = new Set(
    owner
      ? topo.connections
          .filter(connection => {
            const key = boundInterface(connection, owner)?.key;
            return key !== undefined && ownerKeys.has(key);
          })
          .map(connection => connection.id)
      : []
  );

  // 1. Something on that way dropped the frame. (The cables the frame went
  // along and on from: those of the way to every place it was dropped, and
  // to every device the search stopped at but the last, where it stopped;
  // a frame refused where it arrived did not go on from that cable either)
  const crossed = new Set<NetworkConnection>();
  const stopped = [...outcome.hosts, ...outcome.routers, ...outcome.candidates.map(candidate => candidate.node)];
  const reachedBy = (drop: Drop) => (drop.link && drop.node.link?.id === drop.link.id ? drop.node.prev : drop.node);
  for (const node of [...outcome.drops.map(reachedBy), ...stopped.map(node => node.prev)]) {
    if (!node) continue;
    for (const step of nodePath(node)) if (step.link) crossed.add(step.link);
  }
  const dropped = firstOnRoute(
    outcome.drops,
    drop => drop.link,
    route,
    drop => drop.link !== undefined && ownerLinks.has(drop.link.id),
    crossed
  );
  if (dropped) return dropFailure(topo, dropped);

  // 2. An end device sits in the way
  const blockingHost = firstOnRoute(
    outcome.hosts.filter(host => host.device.id !== owner?.id),
    arrivalLink,
    route
  );
  if (blockingHost) {
    return failure(
      topo,
      `${blockingHost.device.label} is an end device: it does not forward traffic for others`,
      blockingHost
    );
  }

  if (purpose === 'deliver') {
    // 3. A router sits between two devices addressed in one network
    const blockingRouter = firstOnRoute(outcome.routers, arrivalLink, route);
    if (blockingRouter) {
      const behind = failure(
        topo,
        `${target.label} (${wantIp}) is addressed inside the network of ${from.label} but sits ` +
          `behind ${blockingRouter.device.label}: a router does not pass traffic within one network`,
        blockingRouter
      );
      // (the router never takes the packet: whoever looked for the address on its own network gets no answer)
      behind.refused = true;
      return behind;
    }
  } else {
    // 3. A router is there, on another address
    const router = firstOnRoute(outcome.routers, arrivalLink, route) ?? outcome.routers[0];
    if (router) return failure(topo, gatewayMismatch(request, router), undefined);

    // 4. Nothing on this network can route at all, and the destination is right here
    const targetHere = outcome.hosts.find(host => host.device.id === target.id);
    const { destinationIp } = request.packet;
    if (targetHere && isValidIP(destinationIp) && isValidIP(sender.ip)) {
      const sourceNet = getNetworkAddress(sender.ip, sender.mask);
      const targetNet = getNetworkAddress(destinationIp, targetMask(target, destinationIp));
      return failure(
        topo,
        `no router between subnets ${sourceNet} and ${targetNet} — L2 devices cannot route`,
        targetHere.prev?.prev ? targetHere.prev : undefined
      );
    }
  }

  // 5. Whatever was dropped anywhere, else nobody is there. For a gateway,
  // a router that refused the frame at its interface first: nobody has the
  // address because the router is not set up for it (a sub-interface
  // missing), which a drop of the flood elsewhere does not tell
  if (outcome.drops.length > 0) {
    const first =
      outcome.drops.find(drop => drop.storm) ??
      (purpose === 'next-hop' ? outcome.drops.find(drop => drop.refused) : undefined) ??
      outcome.drops[0];
    return dropFailure(topo, first);
  }
  return failure(
    topo,
    purpose === 'deliver'
      ? `${target.label} (${wantIp}) does not answer on the network of ${from.label}`
      : `${sender.uses}: no device has that address on its network`,
    undefined
  );
}

/** Mask of the interface of `device` that carries `ip`, else its device-level mask */
function targetMask(device: NetworkDevice, ip: string): string {
  const iface = listInterfaces(device).find(candidate => candidate.ip === ip);
  return iface?.subnet || device.subnet || '255.255.255.0';
}

/**
 * Find the device that answers for `request.wantIp` on the sender's network.
 * For a gateway (`next-hop`), a device that cannot be verified is accepted
 * with a note; see the header.
 */
export function resolveOnLink(request: L2Request): L2Result {
  if (request.egress && startLinks(request).size === 0) {
    const uncabled = failure(
      request.topo,
      // (a sub-interface has the cables of its port)
      `${interfaceOn(cabledInterface(request.egress), request.from)} has no cable attached`,
      undefined
    );
    uncabled.uncabled = true;
    return uncabled;
  }
  const outcome = walk(request);
  if (outcome.found) return success(request.topo, outcome.found, 'address');

  const unverified = (searched: WalkOutcome) =>
    request.purpose === 'next-hop' ? searched.candidates[0]?.node : undefined;
  const held = heldBack(request, outcome, unverified);
  if (held) return held;

  if (request.purpose === 'next-hop' && outcome.candidates.length > 0) {
    const { node, note } = outcome.candidates[0];
    return success(request.topo, node, 'unverified', [note]);
  }
  return explain(request, outcome);
}

/** A broadcast is for whoever is on the network: no device has this address */
const BROADCAST = '255.255.255.255';

/** An interface a broadcast is heard on */
export interface Listener {
  device: NetworkDevice;
  /** Its interface on the cable the frame arrived by (undefined: end not attached) */
  arrival?: DeviceInterface;
}

export interface BroadcastReach {
  /** False when no cable leaves the interface: the frame never starts */
  cabled: boolean;
  /** Who hears it, each interface once */
  listeners: Listener[];
}

/**
 * Who hears a broadcast sent by `from` out of `egress`: the end devices and
 * the router interfaces on the same network, across switches VLAN by VLAN,
 * through whatever port and cable are up. This is what "the same layer 2
 * network" means in the engine: the search is the one that delivers a frame
 * (see walk), asked for an address nobody has, so that it goes everywhere a
 * frame can go.
 *
 * A broadcast stops where the network does: it does not cross a router or a
 * firewall (not even one without interface addresses, which lets addressed
 * traffic through), nor a device that is not simulated.
 */
export function broadcastReach(
  topo: Topology,
  from: NetworkDevice,
  egress?: DeviceInterface
): BroadcastReach {
  const request = broadcastRequest(topo, from, egress);
  if (startLinks(request).size === 0) return { cabled: false, listeners: [] };
  return { cabled: true, listeners: listenersOf(request, walk(request)).map(({ listener }) => listener) };
}

/**
 * Why a broadcast (see broadcastReach) does not get to a listener it is
 * for: a storm, or a VLAN that spanning tree cuts off, in English and as
 * what holds it back. Undefined when no `wanted` listener would hear it
 * without them either.
 */
export function broadcastHeldBack(
  topo: Topology,
  from: NetworkDevice,
  egress: DeviceInterface | undefined,
  wanted: (listener: Listener) => boolean
): { reason: string; held: HeldBack } | undefined {
  const request = broadcastRequest(topo, from, egress);
  const outcome = walk(request);
  const otherwise = (without: 'blocks' | 'storms') =>
    listenersOf(request, walk(request, without)).find(({ listener }) => wanted(listener))?.node;

  if (outcome.drops.some(drop => drop.storm)) {
    const node = otherwise('storms');
    const hit = node && stormOn(topo, node);
    if (hit) return { reason: hit.reason, held: hit.held };
  }
  if (!outcome.heldBack) return undefined;
  const node = otherwise('blocks');
  const cut = node && blockOn(request, node);
  return cut ? { reason: cut.reason, held: cut.held } : undefined;
}

function broadcastRequest(topo: Topology, from: NetworkDevice, egress: DeviceInterface | undefined): L2Request {
  return {
    topo,
    from,
    egress,
    wantIp: BROADCAST,
    purpose: 'deliver',
    target: from,
    packet: { sourceIp: '0.0.0.0', destinationIp: BROADCAST, service: 'ping', returnTraffic: false },
    sender: { ip: '0.0.0.0', mask: '0.0.0.0', uses: `${from.label} broadcasts` },
  };
}

/** Who heard a broadcast, each interface once, with the way it got there */
function listenersOf(request: L2Request, outcome: WalkOutcome): Array<{ listener: Listener; node: Node }> {
  const { from } = request;
  const senderVlans = senderVlansOf(request);
  const listeners: Array<{ listener: Listener; node: Node }> = [];
  const heard = new Set<string>();
  for (const node of [...outcome.routers, ...outcome.hosts]) {
    // (a second card of the sender, on the same network, is not somebody else)
    if (node.device.id === from.id) continue;
    const between = nodePath(node).slice(1, -1);
    if (between.some(hop => forwardingRole(hop.device) !== 'bridge')) continue;
    if (endpointVlanProblem(node, senderVlans, from) !== undefined) continue;
    const key = `${node.device.id}|${node.arrival?.key ?? ''}`;
    if (heard.has(key)) continue;
    heard.add(key);
    listeners.push({ listener: { device: node.device, arrival: node.arrival }, node });
  }
  return listeners;
}

/**
 * Forwarding by a device that cannot decide where the packet goes (a router
 * without interface addresses, the Internet symbol): the packet is assumed
 * to travel towards its destination along the drawing. It is delivered when
 * the destination is on this side of every addressed router; otherwise it is
 * handed to the addressed router closest to the destination, which routes it
 * properly from there.
 */
export function forwardAssumed(request: L2Request): L2Result {
  const search: L2Request = { ...request, purpose: 'deliver' };
  const outcome = walk(search);
  if (outcome.found) return success(request.topo, outcome.found, 'address');

  // A destination on this side that only a storm or spanning tree keeps off
  // is not beyond a router
  const held = heldBack(search, outcome, searched => searched.routers[0]);
  if (held) return held;

  if (outcome.routers.length > 0) {
    // "Closest" over what works: a router cut off from the destination by a
    // simulated failure is not the one the packet is handed to, and the way
    // there is the one spanning tree leaves open
    const distances = hopDistances(request.topo, request.target.id, { workingOnly: true });
    let chosen = outcome.routers[0];
    for (const router of outcome.routers.slice(1)) {
      const best = distances.get(chosen.device.id) ?? Infinity;
      if ((distances.get(router.device.id) ?? Infinity) < best) chosen = router;
    }
    return success(request.topo, chosen, 'handover');
  }
  return explain(search, outcome);
}

const DISTANCES = memoSlot('hop distances');

/**
 * Hop distances from `originId` to every device reachable on the drawing.
 * With `workingOnly`, cables that are cut, devices that are down (see
 * ./failures) and cables that spanning tree blocks are not crossed.
 */
function hopDistances(
  topo: Topology,
  originId: string,
  options: { workingOnly?: boolean } = {}
): Map<string, number> {
  // (worked out once per topology and origin while a memo is in force: see ./memo)
  return rememberedFor(DISTANCES, topo, `${originId}|${options.workingOnly ? 'working' : 'all'}`, () => {
    const adjacency = buildAdjacency(topo);
    const blocked = options.workingOnly ? spanningTree(topo).blocked : undefined;
    const distances = new Map<string, number>([[originId, 0]]);
    const queue = [originId];
    for (let head = 0; head < queue.length; head++) {
      const currentId = queue[head];
      const distance = distances.get(currentId) ?? 0;
      for (const { neighborId, connection } of adjacency.get(currentId) ?? []) {
        if (distances.has(neighborId)) continue;
        if (
          options.workingOnly &&
          (isLinkCut(topo, connection.id) || isDeviceDown(topo, neighborId) || blocked?.has(connection.id))
        ) {
          continue;
        }
        distances.set(neighborId, distance + 1);
        queue.push(neighborId);
      }
    }
    return distances;
  });
}

/** True when the two devices are joined by cables at all */
export function physicallyConnected(topo: Topology, sourceId: string, targetId: string): boolean {
  return hopDistances(topo, sourceId).has(targetId);
}
