/**
 * Network Engine — ICMP errors
 *
 * A router or a firewall in transit that cannot forward a packet tells its
 * sender with an ICMP error (who sends which: see ./trace). The error goes
 * back as a reply to the dropped packet would: from the router, from the
 * address of the interface the packet came in by, to the address the router
 * saw the packet come from. So a stateful firewall that let the packet
 * through lets the error through too, one that never saw the packet judges
 * the error as a new one (an error is ping to its rules), and a NAT device
 * on the way translates it back. A NAT device that translated the packet
 * also gives the error from a router behind it the address the packet had
 * on its other side, as real ones do (RFC 5508): the sender sees the error
 * come from there. Nobody sends an error about an error.
 *
 * The error goes to the sender of the leg whose packet was dropped: when the
 * reply of a ping is dropped, the error goes to the device that was pinged,
 * and the one that pinged sees nothing come back.
 *
 * What the sender of a ping sees (senderView): the reply; the error, when it
 * comes back; nothing, when nothing comes back (a time out); or nothing to
 * add, when the packet never left its own network (the computer finds out
 * by itself that it has no gateway, no address, nobody answering).
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { FlowResult, IcmpMessage } from './flows';
import type { NatTranslation } from './nat';
import type { IcmpKind, Topology, TraceResult } from './types';
import { devicesById, forwardingRole, isInternetLike } from './topology';
import { traceRoute } from './trace';

/**
 * The way back of the ICMP error about a dropped packet (`dropped.icmpFrom`),
 * from the router that sends it to `senderId`, the sender of the packet,
 * followed as the reply to the packet: the devices it went through up to the
 * router saw it (all of them in a loop, which the packet went round), and
 * the NAT devices remember what they translated. Undefined when nobody sends
 * an error about the packet.
 *
 * `request`: when the dropped packet is a reply, what the NAT devices
 * remember of the request it answers (its `translations`). A device that
 * forwarded the request sent the reply on with its own address in place of
 * the one of the device that answers: it knows the error is for that device.
 */
export function icmpTrip(
  dropped: TraceResult,
  senderId: string,
  topo: Topology,
  request?: readonly NatTranslation[]
): TraceResult | undefined {
  const origin = dropped.icmpFrom;
  if (!origin) return undefined;
  const ids = dropped.hops.map(hop => hop.deviceId);
  const upTo = origin.kind === 'time-exceeded' ? ids.length : ids.lastIndexOf(origin.deviceId) + 1;
  // What a reply was translated into on its way, as a flow translated at
  // its source: the error to the address it left with goes on to the device
  // that answered
  const answered: NatTranslation[] = (request ?? [])
    .filter(entry => entry.kind === 'forward')
    .map(entry => ({ ...entry, kind: 'source' }));
  const translated = [...(dropped.translations ?? []), ...answered];
  // The address the router saw the packet come from: as it arrived, before
  // the router translated it itself
  const own = translated.find(entry => entry.deviceId === origin.deviceId && entry.kind === 'source');
  const seen = own ? own.inside : (dropped.seenSourceIp ?? dropped.sourceIp);
  if (seen === undefined) return undefined;
  return traceRoute(origin.deviceId, senderId, topo, {
    returnTraffic: true,
    requestPath: ids.slice(0, upTo),
    natState: request ? [...answered, ...request, ...(dropped.translations ?? [])] : dropped.translations,
    service: 'ping',
    sourceIp: origin.address,
    targetIp: seen,
    icmpError: true,
  });
}

/**
 * The ICMP error about the packet of leg `leg`, sent by `senderId`, with its
 * way back; undefined when nobody sends one (see FlowResult.icmp).
 * `request`: for a reply, the translations of its request (see icmpTrip).
 */
export function icmpMessage(
  dropped: TraceResult,
  leg: number,
  senderId: string,
  topo: Topology,
  request?: readonly NatTranslation[]
): IcmpMessage | undefined {
  const trace = icmpTrip(dropped, senderId, topo, request);
  if (!dropped.icmpFrom || !trace) return undefined;
  return { ...dropped.icmpFrom, leg, toId: senderId, trace };
}

/**
 * True when the error got back to the device it is for: its way arrived,
 * and ended there (not at a device that took the address for its own)
 */
export function icmpArrived(icmp: Pick<IcmpMessage, 'trace' | 'toId'>): boolean {
  const { hops, verdict } = icmp.trace;
  return verdict === 'success' && hops[hops.length - 1]?.deviceId === icmp.toId;
}

/**
 * The way of the ICMP error of a flow, to be shown after the flow's own:
 * the devices from the router to the sender (to where it is dropped, when
 * it does not get there), and the cables between them (`links[i]` joins
 * `path[i]` and `path[i + 1]`, '' where it is not known). Empty when the
 * flow has no error.
 */
export function icmpAnimation(flow: FlowResult): { path: string[]; links: string[] } {
  const hops = flow.icmp?.trace.hops ?? [];
  return {
    path: hops.map(hop => hop.deviceId),
    links: hops.slice(1).map(hop => hop.viaConnectionId ?? ''),
  };
}

/**
 * True when a packet was dropped at its sender, or on the sender's own
 * network before any router: no device from the one after the sender to the
 * one that dropped it is a router or a firewall, nor an Internet or Cloud
 * symbol (it stands for routers that are not drawn). A router that refused
 * the frame at its own interface (see TraceResult.refusedAtInterface) never
 * took the packet: it counts as one that is down. These are the drops a
 * computer finds out by itself: no gateway, no address, nobody answering on
 * its network.
 */
export function droppedAtHome(trace: TraceResult, topo: Topology): boolean {
  const at = trace.hops.findIndex(hop => hop.status === 'blocked');
  if (at < 0) return false;
  const byId = devicesById(topo);
  return trace.hops.slice(1, trace.refusedAtInterface ? at : at + 1).every(hop => {
    const device = byId.get(hop.deviceId);
    return device === undefined || (forwardingRole(device) !== 'router' && !isInternetLike(device));
  });
}

/** What the sender of a ping sees of it */
export type SenderView =
  /** The reply */
  | { kind: 'reply' }
  /**
   * An ICMP error about its request came back from a router: `address` is
   * where the sender sees it come from, the router's own unless a NAT device
   * on the way back translated it
   */
  | { kind: 'icmp'; icmp: IcmpKind; deviceId: string; address: string }
  /** The request left, and nothing came back */
  | { kind: 'timeout' }
  /** The request never left its network: nothing to add to what the engine says */
  | { kind: 'local' };

/**
 * What the sender of a ping sees of the answer: the reply; the error a
 * router sent about the request, when it gets back to the sender; nothing at
 * all (a time out) when the request is dropped and nobody says so (a
 * firewall, the Internet and a private address, a storm), when the error
 * does not get back, or when the reply is dropped; or nothing to add when
 * the request never left the sender's own network (see droppedAtHome), as
 * for an error of the question itself.
 */
export function senderView(flow: FlowResult, topo: Topology): SenderView {
  if (flow.verdict === 'success') return { kind: 'reply' };
  if (flow.verdict === 'error' || flow.verdict === 'unreachable') return { kind: 'local' };
  const [request] = flow.legs;
  const requestDropped = flow.legs.length === 1 && request.trace.verdict !== 'success';
  if (requestDropped && droppedAtHome(request.trace, topo)) return { kind: 'local' };
  const { icmp } = flow;
  if (requestDropped && icmp && icmp.leg === 0 && icmpArrived(icmp)) {
    const address = icmp.trace.seenSourceIp ?? icmp.address;
    return { kind: 'icmp', icmp: icmp.kind, deviceId: icmp.deviceId, address };
  }
  return { kind: 'timeout' };
}
