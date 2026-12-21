/**
 * Network Engine — Trace
 *
 * Follows one packet from a device to an address, the way the network would
 * carry it. Pure and deterministic: same topology in, same verdict out. How
 * long the packet took is worked out from the hops it gives (see ./latency).
 *
 * At every device that handles the packet at layer 3:
 *
 *  1. the device looks the destination up in its routing table (see
 *     ./addressing): a network it is attached to, a static route, or its
 *     default gateway. No entry → 'blocked' ("no route", "no default gateway")
 *  2. a firewall in transit applies its rules, then its zone policy (see
 *     ./firewall)
 *  3. the packet is carried to the next address across switches, VLAN by
 *     VLAN, through whatever port and cable are up (see ./l2 and ./vlan)
 *
 * until the destination answers, something drops the packet, or the packet
 * comes back to a router it already crossed (routing loop).
 *
 * A router or firewall may also change the addresses of the packet (see
 * ./nat). Before step 1, a packet addressed to the device itself is sent on
 * to whom the device stands for: the server a port forward publishes, or the
 * sender of a flow it translated, when the packet is the reply. After step 2,
 * a new flow that leaves by a port with NAT takes the address of that port.
 * So the firewall of the same device sees real addresses on both sides.
 *
 * The Internet symbol does not carry private addresses (see ./l2): a packet
 * for one is refused where it enters the symbol, and where it leaves it,
 * whoever sent it.
 *
 * A card that takes its address from a DHCP server has the address it is
 * leased, worked out from the drawing before the packet starts (see ./dhcp);
 * a card that got none has no address, and the error says why.
 *
 * Simulated failures (see ./failures) are part of the topology: a device that
 * is down sends and takes nothing, a cable that is cut carries nothing. A
 * route whose interface has no working cable left (cut, or switched off at
 * its other end) is withdrawn, as a device does when it loses the carrier,
 * and the next route for that destination is taken — a backup route written
 * after the main one. A network the device is attached to is not looked for
 * elsewhere: the broken link is the answer.
 *
 * A route whose next hop is on none of the device's networks is left out the
 * same way, with a note: the next route for that destination, or the default
 * one, takes the traffic. When no other route is left, it says why the
 * packet stops there.
 *
 * An address in conflict, held by two devices that can meet (see
 * ./conflicts), is no address to trust: a question to it, or from it, ends
 * there with the reason, and so does a port forward that sends a packet on
 * to one.
 *
 * A router or a firewall in transit that drops the packet because it cannot
 * forward it says so to the sender with an ICMP error (`icmpFrom`, see
 * ./icmp for its way back): "network unreachable" when it has no route, or
 * its only route leaves by an interface that is down; "host unreachable"
 * when nobody takes the packet on the network it sent it to; "time
 * exceeded" in a routing loop, by the router where the time to live of the
 * packet (64 as it is sent; one less at every router that forwards it) runs
 * out. A drop by a firewall rule, by the Internet for a private address, or
 * in a broadcast storm is reported to nobody, and nor is a drop at the
 * sender.
 *
 * Verdicts: 'error' (an endpoint does not exist, has no usable address, or
 * its address is in conflict),
 * 'unreachable' (no cables join the two devices), 'blocked' (dropped on the
 * way, with the reason and the device), 'success'.
 *
 * Whatever is NOT simulated says so in a note instead of passing silently:
 * a link end not attached to a port, a router without interface addresses
 * (it lets traffic through, nothing is verified), a Cloud symbol.
 */

import type { NetworkDevice, ServiceName } from '@/types';
import { isValidIP } from '@/utils/ipHelpers';
import type { IcmpKind, IcmpOrigin, Topology, TraceResult, HopResult } from './types';
import { devicesById, forwardingRole, isInternetLike, isPublicInternet } from './topology';
import { cabledInterface, interfacePhrase } from './interfaces';
import type { DeviceInterface } from './interfaces';
import {
  formatNetwork,
  hasInterfaceAddresses,
  lookupRoute,
  ownedAddresses,
  primaryAddress,
  routingTable,
} from './addressing';
import type { L3Interface, RouteEntry } from './addressing';
import { evaluateFirewall } from './firewall';
import type { Packet } from './firewall';
import { deadInterfaces, isDeviceDown } from './failures';
import { forwardAssumed, physicallyConnected, privateDestination, resolveOnLink } from './l2';
import type { L2Request, L2Result, Unroutable } from './l2';
import { doesNat, matchForward, natAddress } from './nat';
import type { NatTranslation } from './nat';
import { CONVERGENCE } from './stp';
import { noLeaseReason, withLeases } from './dhcp';
import { withOwnMemo } from './memo';
import { addressesMeet, conflictAt } from './conflicts';

/** A packet that crosses more layer 3 devices than this is in a loop */
const MAX_ROUTED_HOPS = 64;

/** The time to live a packet is sent with */
const SENT_TTL = 64;

/** Options for one trace */
export interface TraceOptions {
  /**
   * The packet is the reply to a flow that was just allowed in the opposite
   * direction (ping reply, HTTP response). Firewalls keep state: they let the
   * return traffic of an allowed flow through even when their policy would
   * deny a NEW flow in that direction.
   */
  returnTraffic?: boolean;
  /**
   * For a reply: the devices its request went through, in any order. A
   * firewall knows only the flows it has seen: one that is not in the list
   * judges the reply as a new packet. Undefined: every firewall on the way
   * is taken to have seen the request.
   */
  requestPath?: readonly string[];
  /** What the packet is, for firewall rules (default: ping) */
  service?: ServiceName;
  /**
   * Address the packet is sent to. Default: the target's primary address
   * (see primaryAddress). Set it to aim at one interface of the target.
   */
  targetIp?: string;
  /**
   * Address the packet comes from, as firewalls see it. Default: the address
   * of the interface the source sends from.
   */
  sourceIp?: string;
  /**
   * For a reply: what the NAT devices remember of the flow it answers (the
   * `translations` of the request). They translate the reply back.
   */
  natState?: NatTranslation[];
  /**
   * The packet is an ICMP error itself: nobody sends an error about it
   * (`icmpFrom` stays unset)
   */
  icmpError?: boolean;
  /**
   * The time to live of a probe of traceroute (see ./traceroute). Every router
   * that forwards it takes one off (see lowersTtl); the one where it runs out
   * drops it and answers with "time exceeded" (`ttlExpired` is set), the
   * router that sent it included, when the probe comes back to it round a
   * loop. A router that cannot forward it answers with its own error
   * instead. A probe is not stopped where it comes back to a router: its time
   * to live ends it. Undefined: an ordinary packet, sent with 64, whose loop
   * is stopped where it comes back.
   */
  ttl?: number;
}

/** A device the packet was handed to at layer 3, and the interface it came in by */
interface Visit {
  device: NetworkDevice;
  arrival?: DeviceInterface;
}

/**
 * True when the device takes one off the time to live of a packet it
 * forwards: a router or a firewall that routes, one with interface
 * addresses. A switch, an access point, a router without interface
 * addresses and an Internet or Cloud symbol do not.
 */
export function lowersTtl(device: NetworkDevice): boolean {
  return forwardingRole(device) === 'router' && !isInternetLike(device) && hasInterfaceAddresses(device);
}

/**
 * Who sends an ICMP error from a device the packet was handed to: from the
 * address of the interface it came in by, else from the primary address of
 * the device. Undefined when the device has no address to send it from.
 */
function icmpOrigin(kind: IcmpKind, visit: Visit): IcmpOrigin | undefined {
  const { device, arrival } = visit;
  const address = arrival && isValidIP(arrival.ip) ? arrival.ip : primaryAddress(device);
  return isValidIP(address) ? { kind, deviceId: device.id, address } : undefined;
}

/**
 * Where the time to live of a packet in a routing loop runs out: it is
 * handed to `handed` in order (the devices after the sender, the one it
 * comes back to last), then round `cycle` for ever, and every device that
 * lowers it takes one off `ttl`. Worked out, not walked. Undefined when
 * nothing in the loop lowers it.
 */
function ttlRunsOut(handed: Visit[], cycle: Visit[], ttl: number): Visit | undefined {
  let left = ttl;
  for (const visit of handed) {
    if (lowersTtl(visit.device) && --left === 0) return visit;
  }
  const lowering = cycle.filter(visit => lowersTtl(visit.device));
  return lowering.length > 0 ? lowering[(left - 1) % lowering.length] : undefined;
}

/** What a device decides to do with a packet */
type Decision =
  | { kind: 'direct'; out: L3Interface; entry: RouteEntry; detours: string[] }
  | { kind: 'via'; out: L3Interface; nextHop: string; entry: RouteEntry; detours: string[] }
  | { kind: 'assumed'; note: string }
  | { kind: 'blocked'; reason: string };

/** `port 2` / `eth0`; '' for a device-level address */
function outLabel(out: L3Interface): string {
  return out.iface ? out.iface.label : '';
}

/**
 * `the default route via 10.0.0.2` / `the route 192.168.30.0/24 via 10.0.0.2`
 * / `its own network 192.168.10.0/24`
 */
function routeName(entry: RouteEntry): string {
  if (entry.kind === 'connected') return `its own network ${formatNetwork(entry.network)}`;
  return entry.network.prefix === 0
    ? `the default route via ${entry.nextHop}`
    : `the route ${formatNetwork(entry.network)} via ${entry.nextHop}`;
}

/** `its default gateway 10.0.0.2` / `the route 192.168.30.0/24 via 10.0.0.2` (`the route default via …`) */
function gatewayOrRoute(entry: RouteEntry): string {
  return entry.kind === 'default' && !entry.route
    ? `its default gateway ${entry.nextHop}`
    : `the route ${formatNetwork(entry.network)} via ${entry.nextHop}`;
}

/** The key of the interface a route leaves by, when it leaves by one */
function exitKey(entry: RouteEntry): string | undefined {
  return entry.out?.iface?.key;
}

function decide(device: NetworkDevice, destinationIp: string, topo: Topology): Decision {
  const table = routingTable(device);
  const role = forwardingRole(device);
  const detours: string[] = [];

  // A route whose next hop is on none of the device's networks leads
  // nowhere: the device leaves it out, as a real router does, and the next
  // route for this destination takes the traffic. With none, that route is
  // the answer
  const reachable = table.filter(candidate => candidate.out !== undefined);
  const stranded = lookupRoute(table, destinationIp, { enabledOnly: true });
  let entry = lookupRoute(reachable, destinationIp, { enabledOnly: true });
  if (stranded && !stranded.out && entry) {
    detours.push(
      `${device.label}: ${routeName(stranded)} is unusable (${stranded.nextHop} is on none of its networks), ` +
        `${routeName(entry)} is used instead`
    );
  }

  // A route that leaves by an interface with no working cable left (cut,
  // or switched off at its other end) is withdrawn: the next one for this
  // destination takes over. With none, the route stays and layer 2 says
  // what is broken on its way
  const dead = deadInterfaces(device, topo);
  const deadReason = (candidate: RouteEntry) => dead.get(exitKey(candidate) ?? '');
  if (entry && entry.kind !== 'connected' && deadReason(entry) !== undefined) {
    const alive = reachable.filter(
      candidate => candidate.kind === 'connected' || deadReason(candidate) === undefined
    );
    const backup = lookupRoute(alive, destinationIp, { enabledOnly: true });
    if (backup && backup.nextHop !== undefined) {
      detours.push(
        `${device.label}: ${routeName(entry)} is unusable (${deadReason(entry)}), ` +
          `${routeName(backup)} is used instead`
      );
      entry = backup;
    }
  }

  if (!entry) {
    // The only way there leaves from an interface that is down
    const down = lookupRoute(table, destinationIp)?.out;
    if (down?.iface && !down.enabled) {
      // A sub-interface is off when its port is: then the port is the one to name
      const off =
        down.iface.kind === 'sub' && down.iface.port.enabled === false ? cabledInterface(down.iface) : down.iface;
      return {
        kind: 'blocked',
        reason: `${interfacePhrase(off)} on ${device.label} is disabled`,
      };
    }
  }

  if (entry?.kind === 'connected' && entry.out) {
    return { kind: 'direct', out: entry.out, entry, detours };
  }

  if (role === 'router' && !hasInterfaceAddresses(device)) {
    return {
      kind: 'assumed',
      note: `${device.label} has no interface addresses: gateway and routing not verified`,
    };
  }
  if (isInternetLike(device)) {
    return { kind: 'assumed', note: `${device.label} is not simulated: traffic assumed to pass` };
  }

  if (!entry?.out || entry.nextHop === undefined) {
    // (the only route there is one that leads nowhere: it says why)
    if (stranded && !stranded.out && stranded.nextHop !== undefined) {
      return {
        kind: 'blocked',
        reason: `${device.label} cannot use ${gatewayOrRoute(stranded)}: that address is on none of its networks`,
      };
    }
    return {
      kind: 'blocked',
      reason:
        role === 'router'
          ? `${device.label} has no route to ${destinationIp}`
          : `no default gateway configured on ${device.label}`,
    };
  }
  return { kind: 'via', out: entry.out, nextHop: entry.nextHop, entry, detours };
}

/** What a router's hop says about the way it sent the packet */
function routeNote(decision: Decision): string | undefined {
  if (decision.kind === 'assumed') return 'routing assumed';
  if (decision.kind === 'blocked') return undefined;
  const label = outLabel(decision.out);
  const network = formatNetwork(decision.entry.network);
  if (decision.kind === 'direct') {
    return label ? `routed: ${network} is on ${label}` : `routed: ${network} is connected`;
  }
  const out = label ? ` (${label})` : '';
  return decision.entry.network.prefix === 0
    ? `routed: default route via ${decision.nextHop}${out}`
    : `routed: ${network} via ${decision.nextHop}${out}`;
}

/** "PC-1 uses gateway 192.168.10.1" — how the device came to want its next hop */
function describeUse(device: NetworkDevice, decision: Decision): string {
  if (decision.kind !== 'via') return `${device.label} sends on its own network`;
  if (decision.entry.network.prefix === 0) {
    return `${device.label} uses gateway ${decision.nextHop}`;
  }
  return `${device.label} routes ${formatNetwork(decision.entry.network)} via ${decision.nextHop}`;
}

function makeHop(
  device: NetworkDevice,
  status: HopResult['status'],
  note?: string,
  viaConnectionId?: string
): HopResult {
  const hop: HopResult = {
    deviceId: device.id,
    label: device.label,
    deviceType: device.type,
    status,
    note,
  };
  if (viaConnectionId !== undefined) hop.viaConnectionId = viaConnectionId;
  return hop;
}

function joined(notes: string[]): string | undefined {
  return notes.length > 0 ? notes.join('; ') : undefined;
}

/**
 * Follow a packet from `sourceId` to `targetId` (see the header).
 */
export function traceRoute(
  sourceId: string,
  targetId: string,
  drawing: Topology,
  options: TraceOptions = {}
): TraceResult {
  // (every step of the way asks for the spanning tree: once is enough)
  return withOwnMemo(() => follow(sourceId, targetId, drawing, options));
}

function follow(sourceId: string, targetId: string, drawing: Topology, options: TraceOptions): TraceResult {
  // A card on DHCP has the address it is leased (see ./dhcp)
  const topo = withLeases(drawing);
  const byId = devicesById(topo);
  const source = byId.get(sourceId);
  const target = byId.get(targetId);
  const notes: string[] = [];

  // 1. Endpoint validation
  if (!source) {
    return { verdict: 'error', hops: [], failureReason: `source device "${sourceId}" not found`, notes };
  }
  if (!target) {
    return { verdict: 'error', hops: [], failureReason: `target device "${targetId}" not found`, notes };
  }

  let targetIp = options.targetIp ?? primaryAddress(target);
  /** The address the packet is sent to, whatever it is translated into later */
  const sentTo = targetIp;
  // (a reply leaves from the address its request reached: the mailbox of a
  // cloud provider, beyond an Internet symbol that has no address of its own)
  for (const [device, ip] of [
    [source, options.sourceIp ?? primaryAddress(source)],
    [target, targetIp],
  ] as const) {
    if (!ip) {
      return {
        verdict: 'error',
        hops: [],
        // (a card waiting for an address says what it is waiting for)
        failureReason: noLeaseReason(topo, device) ?? `${device.label} has no IP address configured`,
        notes,
      };
    }
    if (!isValidIP(ip)) {
      return {
        verdict: 'error',
        hops: [],
        failureReason: `${device.label} has an invalid IP address (${ip})`,
        notes,
      };
    }
  }

  // An address two devices have: which of them answers cannot be told (see
  // ./conflicts). A device asking itself is answered without the packet
  // leaving it
  const holder = ownedAddresses(target).includes(targetIp)
    ? target
    : topo.devices.find(device => ownedAddresses(device).includes(targetIp));
  const clash = sourceId !== targetId && holder ? conflictAt(topo, holder.id, targetIp) : undefined;
  if (clash) return { verdict: 'error', hops: [], failureReason: clash, notes };

  // 2. Cables
  if (!physicallyConnected(topo, sourceId, targetId)) {
    return {
      verdict: 'unreachable',
      hops: [],
      failureReason: `no physical path between ${source.label} and ${target.label}`,
      notes,
    };
  }

  const hops: HopResult[] = [];
  let sourceIp = options.sourceIp ?? primaryAddress(source);

  // 3. A device that is down (simulated failure) sends nothing
  if (isDeviceDown(topo, sourceId)) {
    const reason = `${source.label} is down`;
    return {
      verdict: 'blocked',
      hops: [makeHop(source, 'blocked', reason)],
      failureReason: reason,
      notes,
      sourceIp,
      targetIp,
    };
  }

  if (sourceId === targetId) {
    // Pinging itself: trivially delivered
    return { verdict: 'success', hops: [makeHop(source, 'delivered')], notes, sourceIp, targetIp };
  }

  const service = options.service ?? 'ping';
  const isReply = options.returnTraffic ?? false;
  /** What the firewalls on the way back know of the request (see TraceOptions) */
  const requestPath =
    isReply && options.requestPath !== undefined ? new Set(options.requestPath) : undefined;
  const natState = options.natState ?? [];
  /** What the NAT devices on the way will remember of this flow */
  const translations: NatTranslation[] = [];
  /** The address the packet is sent from, whatever it is translated into later */
  let sentFrom = sourceIp;
  /** The addresses of the packet, for the result: as sent, and as they ended up */
  const addresses = (): Pick<
    TraceResult,
    'sourceIp' | 'targetIp' | 'seenSourceIp' | 'reachedIp' | 'translations'
  > => ({
    sourceIp: sentFrom,
    targetIp: sentTo,
    ...(sourceIp !== sentFrom ? { seenSourceIp: sourceIp } : {}),
    ...(targetIp !== sentTo ? { reachedIp: targetIp } : {}),
    ...(translations.length > 0 ? { translations } : {}),
  });

  /**
   * The device that has an address, `target` first when it is one of its
   * own; else one that `from` meets over it (two sites may use the same
   * private address: see addressesMeet), else the first drawn
   */
  const ownerOf = (ip: string, from: NetworkDevice): NetworkDevice | undefined => {
    if (ownedAddresses(target).includes(ip)) return target;
    const owners = topo.devices.filter(device => ownedAddresses(device).includes(ip));
    if (owners.length < 2) return owners[0];
    const meet = addressesMeet(topo);
    return owners.find(owner => meet(from.id, owner.id, ip)) ?? owners[0];
  };
  /**
   * The device the packet is addressed to at this point of the way. It is
   * `target` unless the packet is aimed at an address of a NAT device that
   * stands for it (a published address, or the address a flow went out with).
   */
  let addressee = ownerOf(targetIp, source) ?? target;

  /**
   * What a device does with a packet addressed to itself when it stands for
   * somebody else: the address to send it on to, and why. Undefined when the
   * packet is simply for the device.
   */
  const standsFor = (
    device: NetworkDevice
  ): { to: string; why: string; remember?: NatTranslation } | undefined => {
    if (isReply) {
      const known = natState.find(
        entry => entry.deviceId === device.id && entry.kind === 'source' && entry.outside === targetIp
      );
      return known ? { to: known.inside, why: 'reply to a translated flow' } : undefined;
    }
    const match = matchForward(device, service, targetIp);
    if (!match) return undefined;
    return {
      to: match.forward.to,
      why: `port forward ${match.number}`,
      remember: { deviceId: device.id, kind: 'forward', inside: match.forward.to, outside: targetIp },
    };
  };

  const addNotes = (extra: string[]) => {
    for (const note of extra) {
      // One "per-port rules skipped" is enough to say the trace is partial,
      // and one port that spanning tree had to open says it takes its time
      const once = ['per-port rules skipped', CONVERGENCE].find(end => note.endsWith(end));
      if (once !== undefined && notes.some(existing => existing.endsWith(once))) continue;
      if (!notes.includes(note)) notes.push(note);
    }
  };
  let current = source;
  let arrival: DeviceInterface | undefined;
  /** Id of the cable `current` was reached by */
  let arrivalLink: string | undefined;
  const crossed = new Set<string>();
  /** The devices the packet was handed to, step by step: the sender first */
  const visits: Visit[] = [];
  /** What is left of the time to live of a probe (see TraceOptions.ttl) */
  let ttlLeft = options.ttl;

  /** The packet is dropped at `device`, reached by the cable `via` */
  const blocked = (
    device: NetworkDevice,
    reason: string,
    via: string | undefined = arrivalLink,
    unroutable?: Unroutable
  ): TraceResult => {
    hops.push(makeHop(device, 'blocked', reason, via));
    return {
      verdict: 'blocked',
      hops,
      failureReason: reason,
      notes,
      ...addresses(),
      ...(unroutable ? { unroutable } : {}),
    };
  };
  /**
   * `result`, with the ICMP error that the router `visit` sends about the
   * packet: never about an error, and never by the sender itself
   */
  const reported = (
    result: TraceResult,
    kind: IcmpKind,
    visit: Visit = { device: current, arrival }
  ): TraceResult => {
    if (options.icmpError || visit.device.id === sourceId || forwardingRole(visit.device) !== 'router') {
      return result;
    }
    const origin = icmpOrigin(kind, visit);
    return origin ? { ...result, icmpFrom: origin } : result;
  };
  /** Record what an L2 step went through; returns the failure, if any */
  const record = (
    device: NetworkDevice,
    hopNotes: string[],
    result: L2Result
  ): TraceResult | undefined => {
    addNotes(result.notes);
    if (result.ok) {
      hops.push(makeHop(device, 'forwarded', joined(hopNotes), arrivalLink));
      for (const hop of result.transit) {
        hops.push(makeHop(hop.device, 'forwarded', joined(hop.notes), hop.link?.id));
      }
      return undefined;
    }
    if (result.path.length === 0) {
      return blocked(device, result.reason, arrivalLink, result.unroutable);
    }
    hops.push(makeHop(device, 'forwarded', joined(hopNotes), arrivalLink));
    const dropAt = result.path[result.path.length - 1];
    for (const hop of result.path.slice(0, -1)) {
      hops.push(makeHop(hop.device, 'forwarded', joined(hop.notes), hop.link?.id));
    }
    return blocked(dropAt.device, result.reason, dropAt.link?.id, result.unroutable);
  };

  for (let step = 0; step <= MAX_ROUTED_HOPS; step++) {
    const hopNotes: string[] = [];
    if (current.id === addressee.id) {
      // The packet is for this device, unless the device stands for another
      // (a device does not translate what it sends itself)
      const onward = step > 0 ? standsFor(current) : undefined;
      const next = onward ? ownerOf(onward.to, current) : undefined;
      if (!onward || next?.id === current.id) {
        hops.push(makeHop(current, 'delivered', undefined, arrivalLink));
        return { verdict: 'success', hops, notes, ...addresses() };
      }
      if (!next) {
        return blocked(
          current,
          `${current.label} sends ${targetIp} on to ${onward.to} (${onward.why}), an address no device has`
        );
      }
      const onwardClash = conflictAt(topo, next.id, onward.to);
      if (onwardClash) return blocked(current, onwardClash);
      hopNotes.push(`NAT: destination ${targetIp} → ${onward.to} (${onward.why})`);
      if (onward.remember) translations.push(onward.remember);
      targetIp = onward.to;
      addressee = next;
    }
    // (a probe is not stopped where it comes back: its time to live ends it)
    const comesBack = options.ttl === undefined && crossed.has(current.id);
    if (comesBack || step === MAX_ROUTED_HOPS) {
      const looped = blocked(current, `routing loop: the packet comes back to ${current.label}`);
      if (options.ttl !== undefined) return looped;
      // Its time to live runs out somewhere in the loop, at the router that
      // says so to the sender
      const closing: Visit = { device: current, arrival };
      const back = visits.findIndex(visit => visit.device.id === closing.device.id);
      const runsOut = ttlRunsOut(
        [...visits.slice(1), closing],
        back < 0 ? [] : [...visits.slice(back + 1), closing],
        SENT_TTL
      );
      return runsOut ? reported(looped, 'time-exceeded', runsOut) : looped;
    }
    crossed.add(current.id);
    visits.push({ device: current, arrival });

    // The Internet carries no private address out, as it carries none in
    // (see ./l2): a packet that leaves it for one is refused with the reason
    // it is refused with on the way in, whoever sent it, the symbol itself
    // included
    if (isPublicInternet(current)) {
      const refused = privateDestination(
        topo,
        current,
        { sourceIp, destinationIp: targetIp, service, returnTraffic: isReply },
        addressee
      );
      if (refused) return blocked(current, refused.reason, arrivalLink, refused.unroutable);
    }

    const isSource = step === 0;
    const decision = decide(current, targetIp, topo);
    if (decision.kind === 'blocked') return reported(blocked(current, decision.reason), 'net-unreachable');
    if (decision.kind !== 'assumed') addNotes(decision.detours);

    if (isSource && options.sourceIp === undefined && decision.kind !== 'assumed') {
      sourceIp = decision.out.ip;
      sentFrom = sourceIp;
    }
    // (the reply to an address two devices have may reach either of them)
    const ownClash = isSource && options.sourceIp === undefined ? conflictAt(topo, source.id, sourceIp) : undefined;
    if (ownClash) return { verdict: 'error', hops: [], failureReason: ownClash, notes, ...addresses() };
    // What a firewall on this device sees: the destination already translated
    // (above), the source not yet (below)
    const packet: Packet = {
      sourceIp,
      destinationIp: targetIp,
      service,
      returnTraffic: isReply,
      ...(requestPath ? { requestPath } : {}),
    };
    if (!isSource && forwardingRole(current) === 'router') {
      const note = routeNote(decision);
      if (note) hopNotes.push(note);
    }

    /** Apply the firewall of a device in transit; returns the failure, if any */
    const filter = (egress: DeviceInterface | undefined): TraceResult | undefined => {
      if (isSource) return undefined;
      const verdict = evaluateFirewall(current, arrival, egress, packet);
      if (!verdict) return undefined;
      addNotes(verdict.skipped);
      if (!verdict.allowed) return blocked(current, verdict.text);
      hopNotes.push(verdict.text);
      addNotes([verdict.text]);
      return undefined;
    };
    /**
     * The source of the packet as it leaves a device in transit by `egress`:
     * a reply to a flow the device forwarded takes back the address the flow
     * was sent to; an ICMP error about a flow the device translated, sent by
     * a router behind it, takes the address the flow has outside, whatever
     * way it leaves the device (as real NAT devices do: RFC 5508, the
     * translation belongs to the flow, not to a port), unless it is addressed
     * to the address the flow has on either side of the device (an error
     * going back to a sender behind a masquerade keeps its source); a new flow
     * that leaves by a port with NAT takes the address of that port, and the
     * device remembers it.
     */
    const translateSource = (egress: DeviceInterface | undefined) => {
      if (isSource) return;
      if (isReply) {
        const known = natState.find(
          entry => entry.deviceId === current.id && entry.kind === 'forward' && entry.inside === sourceIp
        );
        if (known) {
          hopNotes.push(`NAT: source ${sourceIp} → ${known.outside} (reply to a forwarded flow)`);
          sourceIp = known.outside;
          return;
        }
        // The error goes out when it is not for the address the flow has on
        // either side of the device (going back in, the device has already
        // sent it on from its outside address to its inside one: see standsFor)
        const related = options.icmpError
          ? natState.find(
              entry => entry.deviceId === current.id && entry.inside !== targetIp && entry.outside !== targetIp
            )
          : undefined;
        if (related && related.outside !== sourceIp) {
          hopNotes.push(`NAT: source ${sourceIp} → ${related.outside} (ICMP error about a translated flow)`);
          sourceIp = related.outside;
        }
        return;
      }
      if (!egress || !doesNat(egress)) return;
      const address = natAddress(egress);
      if (!address) {
        addNotes([`NAT on ${current.label} ${egress.label} has no address to translate to: not applied`]);
        return;
      }
      if (address === sourceIp) return;
      hopNotes.push(`NAT: source ${sourceIp} → ${address}`);
      translations.push({ deviceId: current.id, kind: 'source', inside: sourceIp, outside: address });
      sourceIp = address;
    };

    const request = (): Omit<L2Request, 'egress' | 'wantIp' | 'purpose'> => ({
      topo,
      from: current,
      target: addressee,
      // (with the source as it is on the cable: translated, if it was)
      packet: { ...packet, sourceIp },
      sender: {
        ip: decision.kind === 'assumed' ? sourceIp : decision.out.ip,
        mask: decision.kind === 'assumed' ? '255.255.255.0' : decision.out.mask,
        uses: describeUse(current, decision),
      },
    });

    let result: L2Result;
    if (decision.kind === 'assumed') {
      addNotes([decision.note]);
      result = forwardAssumed({ ...request(), wantIp: targetIp, purpose: 'deliver' });
      if (result.ok) {
        const denied = filter(result.departure);
        if (denied) return denied;
        translateSource(result.departure);
      }
    } else {
      const denied = filter(decision.out.iface);
      if (denied) return denied;
      translateSource(decision.out.iface);
      result = resolveOnLink({
        ...request(),
        egress: decision.out.iface,
        wantIp: decision.kind === 'direct' ? targetIp : decision.nextHop,
        purpose: decision.kind === 'direct' ? 'deliver' : 'next-hop',
      });
    }

    // A probe whose time to live runs out here goes no further, if the
    // router got it across (or on its way to a drop that tells nobody)
    const across = result.ok || result.silent !== undefined;
    if (ttlLeft !== undefined && across && !isSource && lowersTtl(current) && --ttlLeft === 0) {
      const expired: TraceResult = {
        ...blocked(current, `time to live exceeded in transit at ${current.label}`),
        ttlExpired: true,
      };
      if (current.id !== sourceId) return reported(expired, 'time-exceeded');
      // (a probe that came back round a loop to the router that sent it runs
      // out there: the router answers itself, from the interface it came back by)
      const origin = options.icmpError ? undefined : icmpOrigin('time-exceeded', { device: current, arrival });
      return origin ? { ...expired, icmpFrom: origin } : expired;
    }
    const failed = record(current, hopNotes, result);
    if (failed) {
      // The router the sender hands the packet to refuses it at its own
      // interface: to the sender, the same as that router being down
      if (isSource && !result.ok && result.refused) return { ...failed, refusedAtInterface: true };
      // A router that cannot get the packet across says so, unless what
      // stopped it on the way tells nobody (see L2Failure.silent). Its own
      // way out being down (its cables cut, or none at all) is a route it no
      // longer has
      if (result.ok || result.silent || decision.kind === 'assumed') return failed;
      const exit = decision.out.iface;
      const down = result.uncabled === true || (exit !== undefined && deadInterfaces(current, topo).has(exit.key));
      return reported(failed, down ? 'net-unreachable' : 'host-unreachable');
    }
    if (!result.ok) break; // unreachable: record() returns the failure

    // Somebody else answers for the destination address before the target does
    if (decision.kind !== 'via' && result.match === 'address' && result.device.id !== addressee.id) {
      return blocked(
        result.device,
        `${result.device.label} answers for ${targetIp} before ${addressee.label}: the address is used twice`
      );
    }

    current = result.device;
    arrival = result.arrival;
    arrivalLink = result.link?.id;
  }

  return blocked(current, `routing loop: the packet comes back to ${current.label}`);
}
