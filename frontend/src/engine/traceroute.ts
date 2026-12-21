/**
 * Network Engine — Traceroute
 *
 * Which routers a packet crosses on its way, found out as `traceroute -I`
 * and `tracert` find it: echo requests (pings) sent with a time to live of
 * 1, 2, 3… Every router or firewall that forwards a probe takes one off (see
 * lowersTtl in ./trace); the one where it runs out drops it and answers
 * "time exceeded", from the address of the interface the probe came in by.
 * The answer comes back as any ICMP error does (see ./icmp); a router whose
 * answer does not get back is a hop with no answer, and the list goes on.
 *
 * The probes go where a ping goes, aimed at the same address (see ./flows).
 * The list stops:
 *
 *  - at the destination, when it answers and its reply comes back;
 *  - at a router that cannot forward the probe and says so: !N (network
 *    unreachable), !H (host unreachable);
 *  - after one hop with no answer, where the probe is dropped and nobody
 *    says so (a firewall rule, the Internet and a private address, a
 *    storm), or where the reply of the destination does not come back. A
 *    real traceroute would go on with no answer up to hop 30;
 *  - in a routing loop, once every router of the loop has answered twice;
 *  - at hop 30.
 *
 * A packet dropped before any router (no gateway, nobody answering on the
 * sender's own network) gives no hop at all.
 *
 * An Internet or Cloud symbol is one hop of its own, with no address and no
 * time: it stands for the routers of the providers, which are not drawn.
 *
 * The time of a router's hop is the way of its probe there, the way of its
 * answer back, and the time of the sender (see ./latency); the time of the
 * destination is that of a ping.
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { Topology, TraceResult, Verdict } from './types';
import { devicesById, isInternetLike } from './topology';
import { traceRoute } from './trace';
import { planAndEvaluateFlow } from './flows';
import { droppedAtHome, icmpArrived, icmpTrip } from './icmp';
import { END_DEVICE_MS, pathMs, roundTripMs } from './latency';
import { withOwnMemo } from './memo';

/** The most hops a traceroute lists */
export const TRACEROUTE_MAX_HOPS = 30;

/** One hop of a traceroute: what came back for one time to live */
export interface TracerouteHop {
  /** The number of the hop, from 1 */
  ttl: number;
  /**
   * router:      a router answered (time exceeded, or !N / !H)
   * destination: the destination answered
   * silent:      no answer came back
   * internet:    an Internet or Cloud symbol, the routers of the providers
   */
  kind: 'router' | 'destination' | 'silent' | 'internet';
  /**
   * Who answered, and from where the sender sees the answer come: a router
   * from the interface the probe came in by, unless a NAT device on the way
   * back gave the answer its own address (a router behind a port forward)
   */
  deviceId?: string;
  address?: string;
  /** Round trip of the probe that got this answer, in ms */
  ms?: number;
  /** The router answered network (!N) or host (!H) unreachable instead of time exceeded */
  mark?: '!N' | '!H';
}

export interface TracerouteResult {
  /** 'success' when the destination answered */
  verdict: Verdict;
  /** Where the probes were sent to, and from */
  targetIp?: string;
  sourceIp?: string;
  hops: TracerouteHop[];
  /** Why the destination was not reached: the reason the engine gives */
  stopReason?: string;
  /** True when the probes went round a routing loop */
  loop?: boolean;
  /** The way of the probe that went farthest, as for a trace */
  animationPath: string[];
  animationLinks: string[];
  /** What the engine notes about the exchange, as for a ping */
  notes: string[];
}

/**
 * Traceroute from `sourceId` to the device `targetId`, aimed at
 * `options.targetIp` when given (as a ping is): see the header. An error of
 * the question itself (a device that does not exist, an address missing)
 * gives no hop, and the reason a ping gives.
 */
export function traceroute(
  topo: Topology,
  sourceId: string,
  targetId: string,
  options: { targetIp?: string } = {}
): TracerouteResult {
  // (every probe reads the same drawing: what they share is worked out once)
  return withOwnMemo(() => probe(topo, sourceId, targetId, options));
}

/** The animation of a trace: its devices, and the cables between them */
function wayOf(trace: TraceResult | undefined): Pick<TracerouteResult, 'animationPath' | 'animationLinks'> {
  const hops = trace?.hops ?? [];
  return {
    animationPath: hops.map(hop => hop.deviceId),
    animationLinks: hops.slice(1).map(hop => hop.viaConnectionId ?? ''),
  };
}

/** `trace` up to the last time it gets to `deviceId` */
function upTo(trace: TraceResult, deviceId: string): TraceResult {
  const at = trace.hops.map(hop => hop.deviceId).lastIndexOf(deviceId);
  return at < 0 ? trace : { ...trace, hops: trace.hops.slice(0, at + 1) };
}

function probe(
  topo: Topology,
  sourceId: string,
  targetId: string,
  options: { targetIp?: string }
): TracerouteResult {
  const flow = planAndEvaluateFlow('ping', sourceId, targetId, topo, options);
  const [request, reply] = flow.legs;
  // The reason of a failure: that of the request itself, else the leg's
  const reasonOf = () => (flow.legs.length === 1 ? request.trace.failureReason : flow.failureReason);
  const result = (
    verdict: Verdict,
    hops: TracerouteHop[],
    way: TraceResult | undefined,
    extra: Partial<TracerouteResult> = {}
  ): TracerouteResult => ({
    verdict,
    ...(request?.trace.targetIp !== undefined ? { targetIp: request.trace.targetIp } : {}),
    ...(request?.trace.sourceIp !== undefined ? { sourceIp: request.trace.sourceIp } : {}),
    hops,
    ...extra,
    ...wayOf(way),
    notes: flow.notes,
  });

  // The question itself is wrong, or the packet never leaves its network
  if (!request || flow.verdict === 'error' || flow.verdict === 'unreachable') {
    return result(flow.verdict, [], request?.trace, { stopReason: request ? reasonOf() : flow.failureReason });
  }
  if (request.trace.verdict !== 'success' && droppedAtHome(request.trace, topo)) {
    return result(request.trace.verdict, [], request.trace, { stopReason: request.trace.failureReason });
  }

  const byId = devicesById(topo);
  const hops: TracerouteHop[] = [];
  /** Adds a hop; false when the list is full */
  const add = (hop: Omit<TracerouteHop, 'ttl'>): boolean => {
    if (hops.length >= TRACEROUTE_MAX_HOPS) return false;
    hops.push({ ttl: hops.length + 1, ...hop });
    return true;
  };
  /** A router's answer that comes back, with its time; else a hop with no answer */
  const answer = (sent: TraceResult, mark?: TracerouteHop['mark']): Omit<TracerouteHop, 'ttl'> => {
    const origin = sent.icmpFrom;
    const back = icmpTrip(sent, sourceId, topo);
    if (!origin || !back || !icmpArrived({ trace: back, toId: sourceId })) return { kind: 'silent' };
    const ms = pathMs(upTo(sent, origin.deviceId), topo) + pathMs(back, topo) + END_DEVICE_MS;
    // (where the sender sees the answer come from: a NAT device on the way may have translated it)
    const address = back.seenSourceIp ?? origin.address;
    return { kind: 'router', deviceId: origin.deviceId, address, ms, ...(mark ? { mark } : {}) };
  };

  /** How many times each router answered, and in which order */
  const times = new Map<string, number>();
  const routers: string[] = [];
  /** Where the routers of a loop start in `routers`, once one came back */
  let loopStart: number | undefined;
  /** Hops of the last probe already accounted for (the sender's) */
  let counted = 1;
  let farthest: TraceResult = request.trace;

  for (let ttl = 1; hops.length < TRACEROUTE_MAX_HOPS; ttl++) {
    const sent = traceRoute(sourceId, request.toId, topo, {
      service: 'ping',
      targetIp: request.trace.targetIp,
      ttl,
    });
    farthest = sent;
    const last = sent.hops[sent.hops.length - 1];
    // The Internet and Cloud symbols it crossed since the last hop: one hop
    // each (one that drops it is the hop with no answer, below)
    for (const hop of sent.hops.slice(counted)) {
      const device = byId.get(hop.deviceId);
      if (device && isInternetLike(device) && hop.status === 'forwarded') add({ kind: 'internet' });
    }
    counted = sent.hops.length;
    if (hops.length >= TRACEROUTE_MAX_HOPS) break;

    const origin = sent.icmpFrom;
    if (sent.ttlExpired) {
      // Its time to live ran out at a router (the router that sent it, when
      // it came back to it round a loop)
      add(answer(sent));
      const at = last.deviceId;
      const seen = (times.get(at) ?? 0) + 1;
      times.set(at, seen);
      routers.push(at);
      if (seen === 2 && loopStart === undefined) loopStart = routers.indexOf(at);
      if (loopStart !== undefined && routers.slice(loopStart).every(id => (times.get(id) ?? 0) >= 2)) break;
      continue;
    }

    // The probe went as far as the packet goes
    if (sent.verdict === 'success') {
      if (flow.verdict === 'success' && reply) {
        add({
          kind: 'destination',
          deviceId: last.deviceId,
          address: request.trace.targetIp,
          ms: roundTripMs(request.trace, reply.trace, topo),
        });
        return result('success', hops, sent);
      }
      // Its reply does not come back
      add({ kind: 'silent' });
      return result(flow.verdict, hops, sent, { stopReason: reasonOf() });
    }
    add(
      origin
        ? answer(sent, origin.kind === 'net-unreachable' ? '!N' : '!H')
        : { kind: 'silent' }
    );
    return result(sent.verdict, hops, sent, { stopReason: sent.failureReason });
  }

  // A loop, or no room left before the destination
  if (loopStart !== undefined) {
    return result(request.trace.verdict, hops, farthest, { stopReason: request.trace.failureReason, loop: true });
  }
  if (request.trace.verdict !== 'success') {
    return result(request.trace.verdict, hops, farthest, { stopReason: request.trace.failureReason });
  }
  return result('blocked', hops, farthest, {
    stopReason: `${byId.get(request.toId)?.label ?? request.toId} is more than ${TRACEROUTE_MAX_HOPS} hops away`,
  });
}
