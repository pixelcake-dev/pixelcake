/**
 * Terminal Executor
 * Bridges parser → engine → stores. This is the ONLY terminal layer allowed
 * to touch Zustand; parser and engine stay pure. Configuration commands go
 * through the same store actions as canvas edits, so they are saved with the
 * drawing like any graphical edit.
 */

import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { dictionaryOf } from '@/i18n';
import { portOverlapsSubinterface, subinterfaceProblems } from '@/utils/interfaceProblems';
import { isBlankPool, tidyPool } from '@/utils/dhcpLabels';
import { impactOf } from '@/utils/impactMemo';
import type { SimulationOutcome } from '@/store/simulationStore';
import { flowOutcome, traceOutcome } from '@/utils/answerOutcome';
import { flowAnimation } from '@/utils/errorTrip';
import { isNameTaken } from '@/utils/newDevice';
import {
  addressConflicts,
  resolveEndpoint,
  suggestEndpoint,
  buildAdjacency,
  primaryIp,
  primaryAddress,
  ownedAddresses,
  traceToDevice,
  planAndEvaluateFlow,
  boundInterface,
  interfaceLinks,
  interfacePhrase,
  listInterfaces,
  requiresExplicitBinding,
  routingTable,
  isBackupRoute,
  deadInterfaces,
  hasInterfaceAddresses,
  formatNetwork,
  canonicalNetwork,
  parseNetwork,
  networkContains,
  prefixToMask,
  maskToPrefix,
  isL3Capable,
  isSwitchLike,
  forwardingRole,
  isVlanAware,
  portVlanMode,
  describePortVlan,
  describeRule,
  isValidRuleEndpoint,
  describeForward,
  forwardAddress,
  forwardProblem,
  DEFAULT_MASK,
  withLeases,
  resolveDhcp,
  leaseOf,
  unservedOf,
  poolAt,
  poolOf,
  poolProblem,
  servesDhcp,
  lookup,
  isHostName,
  hostNameKey,
  servesDns,
  dnsRecordsOf,
  dnsCardOf,
  formatMs,
  roundTripMs,
  linkDelay,
  describeCable,
  describeLinkDelay,
  formatLength,
  isLinkLength,
  isLinkDelay,
  LINK_DELAY_MAX_MS,
  MEDIUM_WORDS,
  spanningTree,
  openedEnds,
  stormReason,
  hasFailures,
  isDeviceDown,
  traceroute,
  TRACEROUTE_MAX_HOPS,
  senderView,
  subInterfaceAt,
  isInternetLike,
} from '@/engine';
import type {
  LinkDelay,
  Topology,
  TraceResult,
  InterfaceLink,
  CabledInterface,
  FlowResult,
  DhcpPoolState,
  DhcpResolution,
  CableEnd,
  SpanningTree,
  StpPort,
  DeviceInterface,
  IcmpKind,
  SenderView,
  SubInterfaceView,
  TracerouteResult,
} from '@/engine';
import { isValidIP } from '@/utils/ipHelpers';
import { BRIDGE_PRIORITY_DEFAULT, BRIDGE_PRIORITY_MAX, BRIDGE_PRIORITY_STEP } from '@/utils/bridgePriority';
import { liveTopology } from '@/utils/liveTopology';
import { parse } from './parser';
import { NCL_VERSION } from './types';
import type { Command, FailureTarget, InterfaceSetting, LinkSetting, StpSetting, TerminalLine, ShowTarget } from './types';
import type {
  DhcpPool,
  DnsRecord,
  FirewallRule,
  FlowModelType,
  NetworkConnection,
  NetworkDevice,
  NetworkInterfaceCard,
  Port,
  PortForward,
  ServiceName,
  StaticRoute,
  SubInterface,
} from '@/types';

export interface TerminalContext {
  /** Label of the device entered via `use <device>`, or null at global scope */
  deviceLabel: string | null;
}

/**
 * Live diagnostic session: the UI starts the canvas packet animation on
 * `animationPath` and prints `hopLines[i]` when the packet reaches path
 * index i, then `finalLines` when the animation completes — so the terminal
 * output follows the visible flow in real time.
 */
export interface LiveTrace {
  animationPath: string[];
  /** The cable of each stretch of `animationPath`, as the engine took them */
  animationLinks?: string[];
  flowModel: FlowModelType;
  /** Aligned with animationPath indices (may be empty, e.g. for ping) */
  hopLines: TerminalLine[];
  /**
   * When `hopLines` is not one line for each stretch of the path (a
   * traceroute prints a line when the probe reaches a router, and some of
   * them take two): the index of `animationPath` each line is printed at,
   * the same number of them as of lines, never going down
   */
  hopAt?: number[];
  finalLines: TerminalLine[];
  /**
   * A name was looked up first: the first `hops` stretches of `animationPath`
   * are the way of the question to the DNS server and back. `lines` are
   * printed when the packet has travelled them, and `hopLines[i]` then
   * belongs to path index `hops + i`.
   */
  lookup?: { hops: number; lines: TerminalLine[] };
  /**
   * How the question ends on the canvas: the device that answers, or the
   * one it stops on, says so with its lamp once the packet has got there
   */
  outcome?: SimulationOutcome | null;
  /**
   * A flow that failed with an ICMP error: the index of `animationPath` the
   * error starts from (the router that sends it back); from there on the
   * packet has the look of a failure. Absent or null without an error.
   */
  icmpFrom?: number | null;
}

export interface ExecutionResult {
  lines: TerminalLine[];
  context: TerminalContext;
  /** When true the UI clears the scrollback before printing `lines` */
  clear?: boolean;
  /** Present when the command should drive the canvas animation */
  liveTrace?: LiveTrace;
  /**
   * How a question that sent no packet ends (it stops on the device it
   * starts from): left on the canvas at once. One that travels carries its
   * end in `liveTrace`.
   */
  outcome?: SimulationOutcome | null;
}

/* ── line helpers ─────────────────────────────────────────────────────── */

const line = (text: string, tone: TerminalLine['tone'] = 'normal'): TerminalLine => ({ text, tone });
const err = (text: string): TerminalLine => line(text, 'error');
const ok = (text: string): TerminalLine => line(text, 'success');
const muted = (text: string): TerminalLine => line(text, 'muted');
const heading = (text: string): TerminalLine => line(text, 'heading');

/**
 * What the commands look at: the canvas on screen, and the failures simulated
 * in presentation mode while it is on, so a ping typed there agrees with the
 * picture.
 */
function snapshot(): Topology {
  return liveTopology();
}

/**
 * What the commands that only read look at: the same drawing as the engine
 * reads it, every card on DHCP carrying the address it is leased.
 * Configuration commands work on `snapshot()`, the drawing as it is kept: a
 * leased address must never be written back as one typed by hand.
 */
function view(): Topology {
  return withLeases(snapshot());
}

/**
 * The device a name or an address stands for, as `topo` has it. An address
 * may be a leased one: it is looked for in the drawing with its leases, and
 * the device is handed back as it is in `topo`.
 */
function findDevice(query: string, topo: Topology): NetworkDevice | undefined {
  const found = resolveEndpoint(query, withLeases(topo))?.device;
  return found ? (topo.devices.find((d) => d.id === found.id) ?? found) : undefined;
}

/**
 * How many devices a name stands for (a drawing from before the windows
 * refused a second device of the same name may have two). An id is one device.
 */
function devicesCalled(query: string, topo: Topology): number {
  if (topo.devices.some((d) => d.id === query.trim())) return 1;
  return topo.devices.filter((d) => isNameTaken(query, [d])).length;
}

/** Resolve a raw name/IP to a device, with a "did you mean" error on miss */
function resolveOrError(
  query: string,
  topo: Topology
): { device: NetworkDevice } | { errorLines: TerminalLine[] } {
  const shared = devicesCalled(query, topo);
  if (shared > 1) {
    return {
      errorLines: [
        err(
          `${shared} devices are called "${query.trim()}": rename one of them (set name of <device> to <name>) and ask again`
        ),
      ],
    };
  }
  const device = findDevice(query, topo);
  if (device) return { device };
  const suggestion = suggestEndpoint(query, topo);
  const errorLines = [err(`device not found: "${query}"`)];
  if (suggestion) errorLines.push(muted(`  did you mean "${suggestion}"?`));
  return { errorLines };
}

function contextDevice(context: TerminalContext, topo: Topology): NetworkDevice | undefined {
  if (!context.deviceLabel) return undefined;
  return findDevice(context.deviceLabel, topo);
}

/**
 * The device a configuration command acts on: the one named in the command,
 * else the `use` context. `usage` completes "specify a device: …".
 */
function targetDevice(
  deviceQuery: string | undefined,
  context: TerminalContext,
  usage: string
): { device: NetworkDevice; topo: Topology } | { errorLines: TerminalLine[] } {
  const topo = snapshot();
  const query = deviceQuery ?? context.deviceLabel ?? undefined;
  if (!query) return { errorLines: [err(`specify a device: "${usage}"`)] };
  const res = resolveOrError(query, topo);
  if ('errorLines' in res) return res;
  return { device: res.device, topo };
}

/** An address typed where a device is expected is the address to aim at */
function typedAddress(query: string): string | undefined {
  const value = query.trim();
  return isValidIP(value) ? value : undefined;
}

/* ── diagnostics rendering ────────────────────────────────────────────── */

/** Format one trace hop as a terminal line */
function hopLine(hop: TraceResult['hops'][number], index: number): TerminalLine {
  const icon = hop.status === 'blocked' ? '✗' : hop.status === 'delivered' ? '●' : '○';
  const tone = hop.status === 'blocked' ? 'error' : hop.status === 'delivered' ? 'success' : 'normal';
  const note = hop.note ? `  — ${hop.note}` : '';
  return line(` ${String(index + 1).padStart(2)}  ${icon} ${hop.label} (${hop.deviceType})${note}`, tone);
}

/** What a command prints at once, and what it prints as the packet travels */
interface Printed {
  lines: TerminalLine[];
  liveTrace?: LiveTrace;
  /** The end of a question that sent no packet (see ExecutionResult) */
  outcome?: SimulationOutcome | null;
}

/** The lines that close a failed flow: where it was dropped */
function droppedAt(flow: FlowResult): TerminalLine[] {
  const blocked = flow.legs.flatMap((l) => l.trace.hops).find((h) => h.status === 'blocked');
  return blocked ? [muted(`  dropped at: ${blocked.label}`)] : [];
}

/** One line per leg of an exchange: `  ✓ HTTP request: PC-1 → Web-01` */
function legLines(flow: FlowResult, topo: Topology): TerminalLine[] {
  const label = (id: string) => topo.devices.find((d) => d.id === id)?.label ?? id;
  return flow.legs.map((leg) => {
    const passed = leg.trace.verdict === 'success';
    return line(
      `  ${passed ? '✓' : '✗'} ${leg.purpose}: ${label(leg.fromId)} → ${label(leg.toId)}`,
      passed ? 'normal' : 'error'
    );
  });
}

/* ── names ────────────────────────────────────────────────────────────── */

/** A name looked up from a device: what is printed and animated, and what was found */
interface NameLookup {
  /** Printed at once: who is asked */
  header: TerminalLine[];
  /** Printed when the question is back: its legs, then the address or the reason */
  lines: TerminalLine[];
  /** The way of the request and of the reply ([] when nothing travelled) */
  path: string[];
  links: string[];
  /** The address the name stands for; undefined when the lookup failed */
  address?: string;
}

/** Ask the DNS server of `source` what address a name stands for (see lookup in the engine) */
function lookUp(name: string, source: NetworkDevice, topo: Topology): NameLookup {
  const found = lookup(topo, source.id, name);
  const asked = found.serverIp ? ` (DNS server ${found.serverIp})` : '';
  const header = [muted(`Looking up ${found.name} from ${source.label}${asked}...`)];

  const lines = found.trip ? legLines(found.trip, topo) : [];
  if (found.address !== undefined) {
    // (a server that asks itself sends nothing)
    const by = found.trip ? found.server?.label : `${source.label} itself`;
    lines.push(ok(`${found.name} is ${found.address} (answered by ${by})`));
  } else {
    // The verdict of the trace, when it is the trip that failed
    const verdict = found.trip && found.trip.verdict !== 'success' ? ` (${found.trip.verdict})` : '';
    lines.push(err(`Lookup failed${verdict}: ${found.failureReason}`));
    if (found.trip) lines.push(...droppedAt(found.trip));
  }
  for (const note of found.trip?.notes ?? []) lines.push(muted(`  note: ${note}`));

  return {
    header,
    lines,
    path: found.trip?.animationPath ?? [],
    links: found.trip?.animationLinks ?? [],
    address: found.address,
  };
}

/**
 * Put a lookup in front of what a command prints: the question to the DNS
 * server is animated first, what it found is printed when it is back, and
 * the command follows. `flowModel` is the colour of a lookup that travels
 * alone.
 */
function afterLookup(found: NameLookup | undefined, rest: Printed, flowModel: FlowModelType): Printed {
  if (!found) return rest;
  // Nothing travelled: there is nothing to wait for
  if (found.path.length < 2) {
    return { ...rest, lines: [...found.header, ...found.lines, ...rest.lines] };
  }
  const after = [...found.lines, ...rest.lines];
  const live = rest.liveTrace;
  if (!live) {
    return {
      lines: found.header,
      liveTrace: {
        animationPath: found.path,
        animationLinks: found.links,
        flowModel,
        hopLines: [],
        finalLines: after,
        // (what follows the lookup sent no packet: its end is the end of the run)
        outcome: rest.outcome,
      },
    };
  }
  return {
    lines: found.header,
    liveTrace: {
      ...live,
      // (the reply ends where the flow starts: on the device that asked)
      animationPath: [...found.path, ...live.animationPath.slice(1)],
      animationLinks: [...found.links, ...(live.animationLinks ?? [])],
      lookup: { hops: found.path.length - 1, lines: after },
      // (the error's place moves along with the stretches of the lookup in front)
      icmpFrom: live.icmpFrom == null ? live.icmpFrom : live.icmpFrom + found.path.length - 1,
    },
  };
}

/** The device a diagnostic starts from: the one named, else the `use` context */
function resolveSource(
  usage: string,
  from: string | undefined,
  context: TerminalContext,
  topo: Topology
): { device: NetworkDevice } | { errorLines: TerminalLine[] } {
  const sourceQuery = from ?? context.deviceLabel ?? undefined;
  if (!sourceQuery) {
    return {
      errorLines: [
        err(`specify a source: "${usage} from <device>" — or enter a device context with "use <device>"`),
      ],
    };
  }
  return resolveOrError(sourceQuery, topo);
}

/** Source and target of a diagnostic, resolved */
interface Ends {
  topo: Topology;
  source: NetworkDevice;
  destination: NetworkDevice;
  targetIp?: string;
}

/**
 * Source and target of a diagnostic, resolved, or the lines saying why not.
 * A target that is neither a device nor an address, and reads as a host
 * name, is looked up from the source first (`found`): the diagnostic then
 * goes to the address it stands for, exactly as if it had been typed.
 */
function resolveEnds(
  verb: string,
  target: string,
  from: string | undefined,
  context: TerminalContext
): (Ends | { errorLines: TerminalLine[] }) & { found?: NameLookup } {
  const topo = view();
  const src = resolveSource(`${verb} ${target}`, from, context, topo);
  if ('errorLines' in src) return src;
  const source = src.device;

  let query = target;
  let found: NameLookup | undefined;
  if (!findDevice(target, topo) && isHostName(target)) {
    found = lookUp(target, source, topo);
    // (a name that finds no address stops the command: the lookup says why)
    if (found.address === undefined) return { errorLines: [], found };
    query = found.address;
  }
  const dst = resolveOrError(query, topo);
  if ('errorLines' in dst) return { ...dst, found };
  return { topo, source, destination: dst.device, targetIp: typedAddress(query), found };
}

function runDiagnostic(
  kind: 'ping' | 'trace',
  target: string,
  from: string | undefined,
  context: TerminalContext,
  service?: ServiceName
): Printed {
  // A web or email trace travels in the colour of its flow
  const flowModel: FlowModelType = service === 'web' || service === 'email' ? service : 'ping';
  const ends = resolveEnds(kind, target, from, context);
  if ('errorLines' in ends) return afterLookup(ends.found, { lines: ends.errorLines }, flowModel);
  return afterLookup(ends.found, diagnose(kind, ends, flowModel, service), flowModel);
}

/** What a ping program says for each ICMP error that comes back */
const ICMP_SAYS: Record<IcmpKind, string> = {
  'net-unreachable': 'Destination net unreachable.',
  'host-unreachable': 'Destination host unreachable.',
  'time-exceeded': 'TTL expired in transit.',
};

/**
 * What the sender of a failed ping sees, in the words of a ping program: the
 * error a router sent back, or that nothing came back. Nothing for a ping
 * that never left its own network.
 */
function senderLines(view: SenderView): TerminalLine[] {
  switch (view.kind) {
    case 'icmp':
      return [err(`Reply from ${view.address}: ${ICMP_SAYS[view.icmp]}`)];
    case 'timeout':
      return [err('Request timed out.')];
    default:
      return [];
  }
}

/** `ping` and `trace` between two ends that were found */
function diagnose(kind: 'ping' | 'trace', ends: Ends, flowModel: FlowModelType, service?: ServiceName): Printed {
  const { topo, source, destination, targetIp } = ends;
  const shownIp = targetIp ?? primaryAddress(destination);
  const lines: TerminalLine[] = [];

  if (kind === 'ping') {
    // Echo semantics: both directions evaluated, round trip animated
    const flow = planAndEvaluateFlow('ping', source.id, destination.id, topo, { targetIp });
    // The address the ping went to: the one typed, the device's own, or the
    // one it is reached at from outside (a note says so)
    const aimedIp = flow.legs[0]?.trace.targetIp ?? shownIp;
    lines.push(muted(`Pinging ${destination.label} (${aimedIp || 'no ip'}) from ${source.label}...`));

    const finalLines: TerminalLine[] = [];
    const [request, reply] = flow.legs;
    if (flow.verdict === 'success' && request && reply) {
      // The request on its path, the reply on its own (see engine/latency)
      const time = formatMs(roundTripMs(request.trace, reply.trace, topo));
      finalLines.push(ok(`Reply from ${aimedIp}: hops=${request.trace.hops.length} time=${time}ms`));
    } else {
      // What the computer that pinged sees, as a ping program says it
      finalLines.push(...senderLines(senderView(flow, topo)));
      finalLines.push(err(`Ping failed (${flow.verdict}): ${flow.failureReason ?? 'unknown reason'}`));
      finalLines.push(...droppedAt(flow));
    }
    for (const note of flow.notes) finalLines.push(muted(`  note: ${note}`));

    // (a ping that fails with an ICMP error goes on with the error's way back to the sender)
    const animation = flowAnimation(flow);
    if (animation.path.length >= 2) {
      return {
        lines,
        liveTrace: {
          animationPath: animation.path,
          animationLinks: animation.links,
          flowModel: 'ping',
          hopLines: [],
          finalLines,
          outcome: flowOutcome(flow, 'ping'),
          icmpFrom: animation.icmpFrom,
        },
      };
    }
    return { lines: [...lines, ...finalLines], outcome: flowOutcome(flow, 'ping') };
  }

  // trace: one-way, hop lines revealed as the packet travels
  const { trace: result, note: aimNote } = traceToDevice(source.id, destination.id, topo, {
    service,
    targetIp,
  });
  const asService = service ? ` as ${service}` : '';
  lines.push(
    muted(
      `Tracing route to ${destination.label} (${(result.targetIp ?? shownIp) || 'no ip'}) ` +
        `from ${source.label}${asService}:`
    )
  );

  const hopLines = result.hops.map((hop, i) => hopLine(hop, i));
  const finalLines: TerminalLine[] = [...(aimNote ? [aimNote] : []), ...result.notes].map((note) =>
    muted(`  note: ${note}`)
  );
  if (result.verdict === 'success') {
    finalLines.push(ok('Trace complete: destination reached.'));
  } else {
    finalLines.push(err(`Trace failed (${result.verdict}): ${result.failureReason ?? 'unknown reason'}`));
  }

  const animationPath = result.hops.map((h) => h.deviceId);
  if (animationPath.length >= 2) {
    const animationLinks = result.hops.slice(1).map((h) => h.viaConnectionId ?? '');
    return {
      lines,
      liveTrace: {
        animationPath,
        animationLinks,
        flowModel,
        hopLines,
        finalLines,
        outcome: traceOutcome(result),
      },
    };
  }
  return { lines: [...lines, ...hopLines, ...finalLines], outcome: traceOutcome(result) };
}

/** `traceroute <target> [from <device>]` */
function runTraceroute(target: string, from: string | undefined, context: TerminalContext): Printed {
  const ends = resolveEnds('traceroute', target, from, context);
  if ('errorLines' in ends) return afterLookup(ends.found, { lines: ends.errorLines }, 'ping');
  return afterLookup(ends.found, route(ends), 'ping');
}

/** The lines of one hop of a traceroute */
function tracerouteHopLines(
  hop: TracerouteResult['hops'][number],
  labelOf: (id: string | undefined) => string,
  last: boolean,
  result: TracerouteResult
): TerminalLine[] {
  const number = ` ${String(hop.ttl).padStart(2)}  `;
  switch (hop.kind) {
    case 'router': {
      const mark = hop.mark ? ` ${hop.mark}` : '';
      const text = `${number}${labelOf(hop.deviceId)} (${hop.address ?? '?'})  ${formatMs(hop.ms ?? 0)} ms${mark}`;
      return [hop.mark ? err(text) : line(text)];
    }
    case 'destination':
      return [ok(`${number}${labelOf(hop.deviceId)} (${hop.address ?? '?'})  ${formatMs(hop.ms ?? 0)} ms`)];
    case 'internet':
      return [muted(`${number}${labelOf(hop.deviceId)}  (routers of the providers, not drawn)`)];
    case 'silent': {
      const lines = [muted(`${number}* * *`)];
      // The probe was dropped here and nobody said so: the end of the list
      if (last && result.verdict !== 'success') {
        lines.push(
          muted(`    no answer from here on: ${result.stopReason ?? 'the probe was dropped'}`),
          muted(`    (a real traceroute keeps printing * * * up to hop ${TRACEROUTE_MAX_HOPS})`)
        );
      }
      return lines;
    }
  }
}

/**
 * Where a traceroute leaves its answer on the board: the destination when it
 * answered; else the device where the ping the probes are made of stops (the
 * engine's traceroute is built on that ping), the one `ping` lights
 */
function routeOutcome(result: TracerouteResult, ends: Ends): SimulationOutcome | null {
  const { topo, source, destination, targetIp } = ends;
  if (result.verdict === 'success') return { arrives: true, deviceId: destination.id };
  const end = flowOutcome(planAndEvaluateFlow('ping', source.id, destination.id, topo, { targetIp }), 'ping');
  // (a ping that arrives where the list of hops ran out first is no stop of its own)
  return end && !end.arrives ? end : null;
}

/** A traceroute between two ends that were found */
function route(ends: Ends): Printed {
  const { topo, source, destination, targetIp } = ends;
  const result = traceroute(topo, source.id, destination.id, { targetIp });
  const shownIp = (result.targetIp ?? targetIp ?? primaryAddress(destination)) || 'no ip';
  const lines = [
    muted(`Traceroute to ${destination.label} (${shownIp}) from ${source.label}, ${TRACEROUTE_MAX_HOPS} hops max:`),
  ];

  // Where the probe is when each hop answers: the stretch of its way
  const path = result.animationPath;
  const byId = new Map(topo.devices.map((d) => [d.id, d]));
  const labelOf = (id: string | undefined) => (id ? (byId.get(id)?.label ?? id) : '?');
  const at: number[] = [];
  const names: Array<string | undefined> = [];
  let next = 0;
  for (const hop of result.hops) {
    let index = -1;
    if (hop.kind === 'router' && hop.deviceId) index = path.indexOf(hop.deviceId, next);
    else if (hop.kind === 'destination') index = path.length - 1;
    else if (hop.kind === 'internet') {
      index = path.findIndex((id, i) => {
        const device = byId.get(id);
        return i >= next && i > 0 && device !== undefined && isInternetLike(device);
      });
    }
    if (index >= 0) next = index + 1;
    at.push(index);
    names.push(hop.kind === 'internet' && index >= 0 ? path[index] : hop.deviceId);
  }
  // A hop whose place is not known is printed with the next one that has one, the last with the end
  for (let i = at.length - 1; i >= 0; i--) {
    if (at[i] < 0) at[i] = i + 1 < at.length ? at[i + 1] : path.length - 1;
  }

  const hopLines: TerminalLine[] = [];
  const hopAt: number[] = [];
  result.hops.forEach((hop, i) => {
    const printed = tracerouteHopLines(
      { ...hop, deviceId: hop.deviceId ?? names[i] },
      labelOf,
      i === result.hops.length - 1,
      result
    );
    for (const text of printed) {
      hopLines.push(text);
      hopAt.push(Math.max(at[i], hopAt[hopAt.length - 1] ?? 0));
    }
  });

  const finalLines: TerminalLine[] = result.notes.map((note) => muted(`  note: ${note}`));
  if (result.verdict === 'success') {
    finalLines.push(ok('Traceroute complete: destination reached.'));
  } else {
    if (result.loop) finalLines.push(muted('  the packet goes round a loop: the same routers answer again and again'));
    const reason = result.stopReason ?? 'unknown reason';
    finalLines.push(
      result.verdict === 'error' || result.verdict === 'unreachable'
        ? err(`Traceroute failed (${result.verdict}): ${reason}`)
        : err(`Traceroute stopped: ${reason}`)
    );
  }

  const outcome = routeOutcome(result, ends);
  if (path.length >= 2) {
    return {
      lines,
      liveTrace: {
        animationPath: path,
        animationLinks: result.animationLinks,
        flowModel: 'ping',
        hopLines,
        hopAt,
        finalLines,
        outcome,
      },
    };
  }
  return { lines: [...lines, ...hopLines, ...finalLines], outcome };
}

const FLOW_WORDS: Record<'web' | 'email' | 'download', { verb: string; doing: string; done: string; name: string }> = {
  web: { verb: 'browse', doing: 'Browsing', done: 'Page received from', name: 'Browse' },
  email: { verb: 'mail', doing: 'Mailing', done: 'Mail delivered to', name: 'Mail' },
  download: { verb: 'download', doing: 'Downloading from', done: 'Download complete from', name: 'Download' },
};

/** `browse|mail|download`: a whole exchange, one line per leg */
function runFlow(
  model: 'web' | 'email' | 'download',
  target: string,
  from: string | undefined,
  context: TerminalContext
): Printed {
  const ends = resolveEnds(FLOW_WORDS[model].verb, target, from, context);
  if ('errorLines' in ends) return afterLookup(ends.found, { lines: ends.errorLines }, model);
  return afterLookup(ends.found, exchange(model, ends), model);
}

/** A whole exchange between two ends that were found */
function exchange(model: 'web' | 'email' | 'download', ends: Ends): Printed {
  const words = FLOW_WORDS[model];
  const { topo, source, destination, targetIp } = ends;
  const shownIp = targetIp ?? primaryAddress(destination);

  const emailMode = useNetworkStore.getState().globalNetworkSettings.emailMode ?? 'auto';
  const flow = planAndEvaluateFlow(model, source.id, destination.id, topo, {
    emailMode,
    targetIp: model === 'email' ? undefined : targetIp,
  });
  const label = (id: string) => topo.devices.find((d) => d.id === id)?.label ?? id;
  // A page is asked at the address the request went to, of the device that
  // answers there: a typed public address may be one a firewall publishes a
  // server at (a mail goes by its relay)
  const aimedIp = model === 'email' ? shownIp : (flow.legs[0]?.trace.targetIp ?? shownIp);
  const answers = model === 'email' ? destination.label : label(flow.legs[0]?.toId ?? destination.id);
  const lines = [muted(`${words.doing} ${answers} (${aimedIp || 'no ip'}) from ${source.label}...`)];

  const finalLines = legLines(flow, topo);
  if (flow.verdict === 'success') {
    finalLines.push(ok(`${words.done} ${answers}`));
  } else {
    finalLines.push(err(`${words.name} failed (${flow.verdict}): ${flow.failureReason ?? 'unknown reason'}`));
    finalLines.push(...droppedAt(flow));
  }
  for (const note of flow.notes) finalLines.push(muted(`  note: ${note}`));

  // (a flow that fails with an ICMP error goes on with the error's way back to the sender)
  const animation = flowAnimation(flow);
  if (animation.path.length >= 2) {
    return {
      lines,
      liveTrace: {
        animationPath: animation.path,
        animationLinks: animation.links,
        flowModel: model,
        hopLines: [],
        finalLines,
        outcome: flowOutcome(flow, model),
        icmpFrom: animation.icmpFrom,
      },
    };
  }
  return { lines: [...lines, ...finalLines], outcome: flowOutcome(flow, model) };
}

/** `resolve <name>`: the lookup alone — the server asked, the legs, the address or the reason */
function runResolve(name: string, from: string | undefined, context: TerminalContext): Printed {
  const topo = view();
  const src = resolveSource(`resolve ${name}`, from, context, topo);
  if ('errorLines' in src) return { lines: src.errorLines };
  if (!isHostName(name)) return { lines: [err(notAHostName(name))] };
  return afterLookup(lookUp(name, src.device, topo), { lines: [] }, 'ping');
}

/** Said of what was typed where a host name was expected */
function notAHostName(text: string): string {
  return `"${text}" is not a host name: write it with a dot, as in www.company.example`;
}

/* ── show commands ────────────────────────────────────────────────────── */

/**
 * The address a device is listed with, and whether it is a leased one: a
 * device whose address comes from DHCP is marked `(dhcp)`, also while it has
 * none (`- (dhcp)`). `d` is a device of `view()`.
 */
function addressCell(d: NetworkDevice): string {
  const ip = primaryIp(d);
  const card = (d.nics ?? []).find((nic) => nic.ip === ip && ip !== '');
  const leased = ip ? card?.dhcp === true : (d.nics ?? []).some((nic) => nic.dhcp);
  return leased ? `${ip || '-'} (dhcp)` : ip || '-';
}

function showDevices(topo: Topology): TerminalLine[] {
  if (topo.devices.length === 0) return [muted('no devices on the canvas')];
  // (the column is as wide as it always was until an address says where it comes from)
  const cells = topo.devices.map(addressCell);
  const width = cells.some((cell) => cell.endsWith('(dhcp)')) ? 22 : 16;
  const lines = [heading(`${'DEVICE'.padEnd(24)} ${'TYPE'.padEnd(14)} ${'IP'.padEnd(width)} VLANS`)];
  topo.devices.forEach((d, index) => {
    const vlans = d.vlan && d.vlan.length > 0 ? d.vlan.join(',') : '-';
    lines.push(line(`${d.label.padEnd(24)} ${d.type.padEnd(14)} ${cells[index].padEnd(width)} ${vlans}`));
  });
  return lines;
}

/**
 * `show vlans`: every VLAN with where it lives — the ports of the switches
 * that apply VLANs port by port, and the devices that carry it in their own
 * list.
 */
function showVlans(topo: Topology): TerminalLine[] {
  const membership = new Map<number, string[]>();
  const add = (vlan: number, where: string) => {
    membership.set(vlan, [...(membership.get(vlan) ?? []), where]);
  };
  const footnotes: string[] = [];

  for (const d of topo.devices) {
    if (isVlanAware(d)) {
      // vlan → its access ports and the trunks that list it
      const access = new Map<number, number[]>();
      const trunks = new Map<number, number[]>();
      for (const p of d.ports ?? []) {
        const mode = portVlanMode(p);
        if (mode.kind === 'access') {
          access.set(mode.vlan, [...(access.get(mode.vlan) ?? []), p.id]);
        } else if (mode.vlans.length === 0) {
          const native = mode.native === 1 ? '' : `, native VLAN ${mode.native}`;
          footnotes.push(`${d.label} port ${p.id} is a trunk for every VLAN${native}`);
        } else {
          for (const vlan of mode.vlans) trunks.set(vlan, [...(trunks.get(vlan) ?? []), p.id]);
          if (mode.native !== 1) footnotes.push(`${d.label} port ${p.id} is a trunk with native VLAN ${mode.native}`);
        }
      }
      for (const vlan of new Set([...access.keys(), ...trunks.keys()])) {
        const parts: string[] = [];
        const accessPorts = access.get(vlan);
        const trunkPorts = trunks.get(vlan);
        if (accessPorts) parts.push(`port${accessPorts.length > 1 ? 's' : ''} ${accessPorts.join(',')}`);
        if (trunkPorts) parts.push(`trunk ${trunkPorts.join(',')}`);
        add(vlan, `${d.label} (${parts.join('; ')})`);
      }
    }
    // a router on a stick: the VLANs of its sub-interfaces
    const subs = new Map<number, string[]>();
    for (const iface of listInterfaces(d)) {
      if (iface.kind === 'sub') subs.set(iface.vlan, [...(subs.get(iface.vlan) ?? []), `${iface.port.id}.${iface.vlan}`]);
    }
    for (const [vlan, names] of subs) add(vlan, `${d.label} (port${names.length > 1 ? 's' : ''} ${names.join(',')})`);
    for (const vlan of d.vlan ?? []) {
      if (!(membership.get(vlan) ?? []).some((where) => where.startsWith(`${d.label} (`))) {
        add(vlan, d.label);
      }
    }
  }

  if (membership.size === 0) return [muted('no VLANs configured (all traffic untagged)')];
  const lines = [heading(`${'VLAN'.padEnd(6)} MEMBERS`)];
  for (const [id, members] of [...membership.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(line(`${String(id).padEnd(6)} ${members.join(', ')}`));
  }
  for (const note of footnotes) lines.push(muted(`  ${note}`));
  return lines;
}

function showConnections(topo: Topology, device?: NetworkDevice): TerminalLine[] {
  const conns = device
    ? topo.connections.filter((c) => c.source === device.id || c.target === device.id)
    : topo.connections;
  if (conns.length === 0) return [muted('no connections')];
  const byId = new Map(topo.devices.map((d) => [d.id, d]));
  const lines = [heading(`CONNECTIONS${device ? ` of ${device.label}` : ''} (${conns.length})`)];
  for (const c of conns) {
    const source = byId.get(c.source);
    const target = byId.get(c.target);
    const a = source?.label ?? c.source;
    const b = target?.label ?? c.target;
    // Interface each end is bound to: a port ("port 3") or a NIC ("eth0");
    // "?" for an end that is not bound, nothing when neither end is
    const sourceIface = source ? boundInterface(c, source, 'source') : undefined;
    const targetIface = target ? boundInterface(c, target, 'target') : undefined;
    const ports =
      sourceIface || targetIface
        ? `  [${sourceIface?.label ?? '?'} ↔ ${targetIface?.label ?? '?'}]`
        : '';
    const meta = [c.type, c.bandwidth].filter(Boolean).join(', ');
    lines.push(line(`  ${a} ↔ ${b}${meta ? `  (${meta})` : ''}${ports}  ${cableText(linkDelay(c, source, target))}`));
  }
  return lines;
}

/**
 * The cable of a link and the time it takes, one way: `fibre, 600 km: 3.0ms`,
 * `copper, automatic: 0.00ms`, `fibre, 600 km: 7.0ms written by hand`
 */
function cableText(delay: LinkDelay): string {
  return `${describeCable(delay)}: ${formatMs(delay.ms)}ms${delay.written ? ' written by hand' : ''}`;
}

/** What an interface is linked to: "SW-Office (port 8)", "SW-Office", or "-" */
function linkText(link: InterfaceLink | undefined): string {
  if (!link) return '-';
  const peer = link.peer?.label ?? '?';
  return link.peerInterface ? `${peer} (${link.peerInterface.label})` : peer;
}

/** ` dns 192.168.30.10` after the gateway of a card that asks a DNS server; '' for one that asks none */
function dnsSuffix(dns: string | undefined): string {
  return dns ? ` dns ${dns}` : '';
}

/**
 * The addressing of a card on one line. Written by hand:
 * `192.168.10.12 / 255.255.255.0 gw 192.168.10.1`. On DHCP:
 * `192.168.20.100 / 255.255.255.0 gw 192.168.20.1 (dhcp from Router-Core port 2)`,
 * or `no address (dhcp: no DHCP server answers on its network)`. A card that
 * asks a DNS server says which after its gateway (` dns 192.168.30.10`).
 */
function cardAddress(dhcp: DhcpResolution, d: NetworkDevice, nic: NetworkInterfaceCard): string {
  if (!nic.dhcp) {
    return `${nic.ip || '-'} / ${nic.subnet || '-'} gw ${nic.gateway || '-'}${dnsSuffix(nic.dns)}`;
  }
  const lease = leaseOf(dhcp, d.id, nic.id);
  if (!lease) {
    return `no address (dhcp: ${unservedOf(dhcp, d.id, nic.id)?.reason ?? 'no lease'})`;
  }
  const pool = poolAt(dhcp, lease.server);
  const from = pool ? ` from ${pool.name}` : '';
  return `${lease.ip} / ${lease.mask} gw ${lease.gateway || '-'}${dnsSuffix(lease.dns)} (dhcp${from})`;
}

/** The ports and sub-interfaces of a device that do NAT, by the name they are typed with (`1`, `1.10`) */
function natInterfaces(d: NetworkDevice): Array<{ name: string; ip: string }> {
  const found: Array<{ name: string; ip: string }> = [];
  for (const iface of listInterfaces(d)) {
    if (iface.kind === 'port' && iface.port.nat) found.push({ name: String(iface.port.id), ip: iface.ip });
    if (iface.kind === 'sub' && iface.sub.nat) found.push({ name: `${iface.port.id}.${iface.vlan}`, ip: iface.ip });
  }
  return found;
}

function showConfig(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const dhcp = resolveDhcp(topo);
  const lines = [heading(`${d.label} — ${d.type}${d.vendor ? ` (${d.vendor})` : ''}`)];
  lines.push(line(`  ip:       ${addressCell(d)}`));
  lines.push(line(`  subnet:   ${d.subnet || '-'}`));
  lines.push(line(`  gateway:  ${d.gateway || '-'}`));
  if (d.location) lines.push(line(`  location: ${d.location}`));
  // The note of the device, line by line under its first one
  (d.notes ?? '').split('\n').filter(Boolean).forEach((text, index) => {
    lines.push(line(`  ${index === 0 ? 'notes:   ' : '         '} ${text}`));
  });
  lines.push(line(`  vlans:    ${d.vlan && d.vlan.length > 0 ? d.vlan.join(', ') : 'none (untagged)'}`));
  if (isSwitchLike(d)) {
    const stp = [d.stp?.enabled === false ? 'off' : 'on', d.stp?.mode ?? 'RSTP', identityText(bridgePriorityOf(d), d.mac)];
    lines.push(line(`  stp:      ${stp.join(', ')} — "show spanning-tree ${d.label}" for its ports`));
  }
  if (d.ports && d.ports.length > 0) {
    const enabled = d.ports.filter((p) => p.enabled).length;
    lines.push(line(`  ports:    ${enabled}/${d.ports.length} enabled — "show ports ${d.label}" for detail`));
  }
  for (const nic of d.nics ?? []) {
    lines.push(line(`  nic ${nic.name}: ${cardAddress(dhcp, d, nic)}${nic.enabled ? '' : ' (disabled)'}`));
  }
  if (d.routes && d.routes.length > 0) {
    lines.push(line(`  routes:   ${d.routes.length} static — "show routes ${d.label}" for the whole table`));
  }
  if (d.firewallRules && d.firewallRules.length > 0) {
    lines.push(line(`  rules:    ${d.firewallRules.length} — "show rules ${d.label}" for detail`));
  }
  const natPorts = natInterfaces(d);
  const forwards = d.portForwards ?? [];
  if (natPorts.length > 0 || forwards.length > 0) {
    const where = natPorts.length > 0 ? `on interface ${natPorts.map((entry) => entry.name).join(', ')}` : 'off';
    const published = `${forwards.length} forward${forwards.length === 1 ? '' : 's'}`;
    lines.push(line(`  nat:      ${where}, ${published} — "show nat ${d.label}" for detail`));
  }
  const pools = dhcp.pools.filter((pool) => pool.deviceId === d.id);
  if (pools.length > 0) {
    const where = pools.map((pool) => pool.iface.label).join(', ');
    lines.push(line(`  dhcp:     hands out addresses on ${where} — "show dhcp ${d.label}" for detail`));
  }
  const names = dnsRecordsOf(d).length;
  if (names > 0) {
    lines.push(line(`  dns:      answers for ${names} name${names === 1 ? '' : 's'} — "show dns ${d.label}" for detail`));
  }
  return lines;
}

/** The VLAN cell of a port: its own, or the default one on a VLAN-aware switch */
function portVlanText(d: NetworkDevice, p: Port): string {
  if (p.vlan !== undefined && !(Array.isArray(p.vlan) && p.vlan.length === 0)) {
    return Array.isArray(p.vlan) ? p.vlan.join(',') : String(p.vlan);
  }
  const mode = portVlanMode(p);
  if (mode.kind === 'trunk') return 'all';
  return isVlanAware(d) ? String(mode.vlan) : '-';
}

function showPorts(topo: Topology, d: NetworkDevice): TerminalLine[] {
  if (!d.ports || d.ports.length === 0) return [muted(`${d.label} has no configurable ports`)];
  const links = interfaceLinks(d, topo.devices, topo.connections);
  // (the column is as wide as it always was until a sub-interface does not fit)
  const subNames = listInterfaces(d).flatMap((iface) => (iface.kind === 'sub' ? [`  ${iface.port.id}.${iface.vlan}`] : []));
  const width = Math.max(6, ...subNames.map((name) => name.length));
  const lines = [
    heading(
      `${'PORT'.padEnd(width)} ${'STATE'.padEnd(10)} ${'MODE'.padEnd(8)} ${'VLAN'.padEnd(10)} ${'ZONE'.padEnd(8)} ${'IP'.padEnd(16)} LINK`
    ),
  ];
  for (const iface of listInterfaces(d)) {
    if (iface.kind === 'sub') {
      // a sub-interface, indented under its port: one VLAN of it, tagged, on the cable of the port
      lines.push(
        line(
          `${`  ${iface.port.id}.${iface.vlan}`.padEnd(width)} ${(iface.enabled ? 'up' : 'down').padEnd(10)} ${'sub'.padEnd(8)} ${String(iface.vlan).padEnd(10)} ${(iface.sub.securityZone ?? '-').padEnd(8)} ${(iface.ip || '-').padEnd(16)} via port ${iface.port.id}`,
          iface.enabled ? 'normal' : 'muted'
        )
      );
      continue;
    }
    if (iface.kind !== 'port') continue;
    const p = iface.port;
    lines.push(
      line(
        `${String(p.id).padEnd(width)} ${(p.enabled ? 'up' : 'down').padEnd(10)} ${(p.portType ?? '-').padEnd(8)} ${portVlanText(d, p).padEnd(10)} ${(p.securityZone ?? '-').padEnd(8)} ${(iface.ip || '-').padEnd(16)} ${linkText(links.get(iface.key))}`,
        p.enabled ? 'normal' : 'muted'
      )
    );
  }
  return lines;
}

/**
 * `show interfaces <device>` — the NCL-standard unified view: every Port and
 * every NIC of a device in one table, whatever kind of hardware it is.
 */
function showInterfaces(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const interfaces = listInterfaces(d);
  if (interfaces.length === 0) {
    return [muted(`${d.label} has no configurable interfaces`)];
  }
  const links = interfaceLinks(d, topo.devices, topo.connections);
  const lines = [
    heading(
      `${'IFACE'.padEnd(10)} ${'KIND'.padEnd(6)} ${'STATE'.padEnd(7)} ${'IP'.padEnd(16)} ${'VLAN'.padEnd(10)} ${'MODE-ZONE'.padEnd(10)} LINK`
    ),
  ];
  for (const iface of interfaces) {
    const state = (iface.enabled ? 'up' : 'down').padEnd(7);
    const ip = (iface.ip || '-').padEnd(16);
    const link = linkText(links.get(iface.key));
    if (iface.kind === 'port') {
      const p = iface.port;
      // A switch port says its mode; any other port says its security zone (the type of the port is in show ports)
      const modeZone = (isSwitchLike(d) ? p.portType : p.securityZone) ?? '-';
      lines.push(
        line(
          `${String(p.id).padEnd(10)} ${'port'.padEnd(6)} ${state} ${ip} ${portVlanText(d, p).padEnd(10)} ${modeZone.padEnd(10)} ${link}`,
          iface.enabled ? 'normal' : 'muted'
        )
      );
    } else if (iface.kind === 'sub') {
      // a sub-interface: one VLAN of its port, on the cable of the port
      lines.push(
        line(
          `${`${iface.port.id}.${iface.vlan}`.padEnd(10)} ${'sub'.padEnd(6)} ${state} ${ip} ${String(iface.vlan).padEnd(10)} ${(iface.sub.securityZone ?? '-').padEnd(10)} via port ${iface.port.id}`,
          iface.enabled ? 'normal' : 'muted'
        )
      );
    } else if (iface.kind === 'nic') {
      // (a card whose address comes from a DHCP server says so where a port says its zone)
      const mode = iface.nic.dhcp ? 'dhcp' : '-';
      lines.push(
        line(
          `${iface.nic.name.padEnd(10)} ${'nic'.padEnd(6)} ${state} ${ip} ${'-'.padEnd(10)} ${mode.padEnd(10)} ${link}`,
          iface.enabled ? 'normal' : 'muted'
        )
      );
    }
  }
  return [...lines, ...conflictLines(topo, d)];
}

/** `  ✗ address conflict: 192.168.20.10 is also on Mail-01`: one line for each address of `d` in conflict */
function conflictLines(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const own = addressConflicts(topo).byDevice.get(d.id);
  if (!own) return [];
  return [...own].map(([ip, devices]) => {
    const others = devices.filter((other) => other.id !== d.id).map((other) => other.label);
    const who = others.length <= 1 ? others.join('') : `${others.slice(0, -1).join(', ')} and ${others[others.length - 1]}`;
    return err(`  ✗ address conflict: ${ip} is also on ${who}`);
  });
}

/** `show ip <device>` — compact addressing summary (also ipconfig/ifconfig). */
function showIp(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const dhcp = resolveDhcp(topo);
  const lines = [heading(`${d.label} — addressing`)];
  lines.push(line(`  ip:       ${addressCell(d)}`));
  lines.push(line(`  subnet:   ${d.subnet || '-'}`));
  lines.push(line(`  gateway:  ${d.gateway || '-'}`));
  // Addressed ports (router/firewall interfaces): the gateways of their networks
  for (const iface of listInterfaces(d)) {
    if (iface.kind === 'port' && iface.port.ip) {
      const port = iface.port;
      lines.push(
        line(
          `  port ${port.id}: ${port.ip} / ${port.subnet || '-'}${port.enabled ? '' : ' (disabled)'}`,
          port.enabled ? 'normal' : 'muted'
        )
      );
    }
    // (a sub-interface is down when its port is: it says so as a port does)
    if (iface.kind === 'sub' && iface.sub.ip) {
      lines.push(
        line(
          `  ${iface.label}: ${iface.sub.ip} / ${iface.sub.subnet || '-'}${iface.enabled ? '' : ' (disabled)'}`,
          iface.enabled ? 'normal' : 'muted'
        )
      );
    }
  }
  for (const nic of d.nics ?? []) {
    lines.push(
      line(
        `  ${nic.name}: ${cardAddress(dhcp, d, nic)}${nic.enabled ? '' : ' (disabled)'}`,
        nic.enabled ? 'normal' : 'muted'
      )
    );
  }
  return [...lines, ...conflictLines(topo, d)];
}

function showNeighbors(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const adjacency = buildAdjacency(topo);
  const neighbors = adjacency.get(d.id) ?? [];
  if (neighbors.length === 0) return [muted(`${d.label} has no connected neighbors`)];
  const byId = new Map(topo.devices.map((dev) => [dev.id, dev]));
  const lines = [heading(`NEIGHBORS of ${d.label} (${neighbors.length})`)];
  for (const n of neighbors) {
    const dev = byId.get(n.neighborId);
    if (dev) lines.push(line(`  ${dev.label.padEnd(24)} ${dev.type.padEnd(14)} ${addressCell(dev)}`));
  }
  return lines;
}

/**
 * `show routes <device>` — the routing table exactly as the engine reads it,
 * with the routes it cannot use marked: an interface switched off, a line
 * down (cut, the device at the other end down, or its port switched off)
 */
function showRoutes(topo: Topology, d: NetworkDevice): TerminalLine[] {
  const lines = [heading(`ROUTES of ${d.label}`)];
  if (isL3Capable(d) && !hasInterfaceAddresses(d)) {
    lines.push(muted(`  ${d.label} has no interface addresses: it lets traffic through, its routes are not used`));
    lines.push(muted(`  give a port its address with: interface <n> ip <address>/<prefix> on ${d.label}`));
  }

  const table = routingTable(d);
  const dead = deadInterfaces(d, topo);
  const outWidth = Math.max(8, ...table.map((entry) => (entry.out?.iface?.label ?? '-').length));
  if (table.length === 0) {
    lines.push(muted('  no routes: the device has no address'));
  } else {
    // (the column is as wide as it always was until `port 1.10` does not fit)
    lines.push(heading(`${'DESTINATION'.padEnd(20)} ${'VIA'.padEnd(16)} ${'OUT'.padEnd(outWidth)} KIND`));
  }
  table.forEach((entry, index) => {
    const out = entry.out ? (entry.out.iface?.label ?? '-') : '?';
    const base = entry.kind === 'default' && !entry.route ? 'default (gateway)' : entry.kind;
    // A second route to the same network waits for the line of the first to go down
    const kind = isBackupRoute(table, index) ? `${base}, backup` : base;
    const row = `${formatNetwork(entry.network).padEnd(20)} ${(entry.nextHop ?? '-').padEnd(16)} ${out.padEnd(outWidth)} ${kind}`;
    if (!entry.out) {
      lines.push(err(`${row}  ✗ next hop on none of its networks`));
    } else if (!entry.out.enabled) {
      lines.push(muted(`${row}  (interface down)`));
    } else if (dead.has(entry.out.iface?.key ?? '')) {
      lines.push(muted(`${row}  (no link: ${dead.get(entry.out.iface?.key ?? '')})`));
    } else {
      lines.push(line(row));
    }
  });
  // Routes the engine refuses: say so instead of hiding them
  for (const route of d.routes ?? []) {
    if (!parseNetwork(route.destination) || !isValidIP(route.nextHop)) {
      lines.push(err(`  ✗ "${route.destination} via ${route.nextHop}" is not a network and an address: ignored`));
    }
  }
  return lines;
}

const ZONE_POLICY =
  'zone policy: untrust → trust, untrust → dmz and dmz → trust denied, the rest allowed';

/** A rule on one line of `show rules`, its number first (blank for the implicit deny) */
function ruleRow(number: string, rule: Pick<FirewallRule, 'action' | 'service' | 'source' | 'destination'>): string {
  return (
    `  ${number.padStart(2)}  ${rule.action.padEnd(5)} ${rule.service.padEnd(6)} ` +
    `from ${rule.source.padEnd(18)} to ${rule.destination}`
  );
}

/**
 * True when the rules end with the implicit deny: one is switched on. On a
 * router it decides what no rule matches; on a firewall, what no rule
 * matches where it cannot tell the zone of both sides
 */
function deniesTheRest(rules: FirewallRule[]): boolean {
  return rules.some((rule) => rule.enabled !== false);
}

/** The last line of the rules of a firewall that has one switched on */
const FIREWALL_IMPLICIT_DENY =
  'without a zone on both sides (a link not attached to a port, a port in no zone): what no rule allows is blocked';

/**
 * The links of a firewall whose zone it cannot tell, in words: the end on
 * the firewall is not attached to a port, or its port is in no zone
 */
function zoneGaps(topo: Topology, firewall: NetworkDevice): string[] {
  const label = (id: string) => topo.devices.find((d) => d.id === id)?.label ?? id;
  const gaps: string[] = [];
  for (const connection of topo.connections) {
    if (connection.source !== firewall.id && connection.target !== firewall.id) continue;
    const peer = label(connection.source === firewall.id ? connection.target : connection.source);
    const iface = boundInterface(connection, firewall);
    if (!iface) gaps.push(`the link to ${peer} is not attached to a port`);
    else if (iface.kind !== 'port' || !iface.port.securityZone) {
      gaps.push(`the link to ${peer} is on ${interfacePhrase(iface)}, which is in no zone`);
    }
  }
  return gaps;
}

/**
 * `show rules <device>` — the rules in order, then what decides when none
 * matches: the zone policy on a firewall, and the implicit deny where it
 * cannot tell both zones once it has a rule switched on; on a router (its
 * access list) the implicit deny once it has a rule switched on, else
 * nothing, so the rest passes
 */
function showRules(d: NetworkDevice): TerminalLine[] {
  const rules = d.firewallRules ?? [];
  const isFirewall = d.type.toLowerCase().includes('firewall');
  if (!isL3Capable(d) && rules.length === 0) {
    return [muted(`${d.label} is not a router or a firewall and has no rules: it filters nothing`)];
  }
  const lines = [heading(`RULES of ${d.label} (the first that matches decides)`)];
  if (rules.length === 0) lines.push(muted('  no rules'));
  rules.forEach((rule, index) => {
    const row = ruleRow(String(index + 1), rule);
    lines.push(rule.enabled === false ? muted(`${row}  (disabled)`) : line(row));
  });
  if (isFirewall) {
    lines.push(muted(`  then the ${ZONE_POLICY}`));
    if (deniesTheRest(rules)) lines.push(muted(`  ${FIREWALL_IMPLICIT_DENY}`));
  } else if (deniesTheRest(rules)) {
    const implicit = { action: 'deny', service: 'any', source: 'any', destination: 'any' } as const;
    lines.push(muted(`${ruleRow('', implicit)}  (implicit: what no rule allows)`));
  } else {
    lines.push(muted(rules.length === 0 ? '  then anything else is allowed' : '  then anything else is allowed: no rule is switched on'));
  }
  lines.push(muted('  the reply to a flow it allowed passes'));
  return lines;
}

/** `show nat <device>` — the ports that translate what leaves by them, then what is published */
function showNat(d: NetworkDevice): TerminalLine[] {
  const forwards = d.portForwards ?? [];
  if (!isL3Capable(d) && forwards.length === 0) {
    return [muted(`${d.label} is a ${d.type}: it translates no addresses`)];
  }
  const lines = [heading(`NAT of ${d.label}`)];
  const natPorts = natInterfaces(d);
  if (natPorts.length === 0) lines.push(muted('  no interface does NAT: what leaves keeps its own address'));
  for (const entry of natPorts) {
    lines.push(
      entry.ip && isValidIP(entry.ip)
        ? line(`  interface ${entry.name.padEnd(3)} what leaves by it takes the address ${entry.ip}`)
        : muted(`  interface ${entry.name.padEnd(3)} has no address: it translates nothing`)
    );
  }
  lines.push(heading('FORWARDS (the first that matches is taken)'));
  if (forwards.length === 0) lines.push(muted('  none: from outside only the device itself is reached'));
  forwards.forEach((forward, index) => {
    const address = forwardAddress(d, forward);
    const row =
      `  ${String(index + 1).padStart(2)}  ${forward.service.padEnd(6)} ` +
      `from interface ${(forward.vlan !== undefined ? `${forward.port}.${forward.vlan}` : String(forward.port)).padEnd(3)} ` +
      `(${address ?? 'no address'}) to ${forward.to}`;
    lines.push(forward.enabled === false ? muted(`${row}  (disabled)`) : line(row));
  });
  return lines;
}

/** One pool on a line: where, its range, what it hands out with it, how much is left */
function poolLine(pool: DhcpPoolState): TerminalLine {
  const head = `  ${pool.name.padEnd(22)} ${pool.pool.start} – ${pool.pool.end}`;
  if (pool.problem) return err(`${head}  ✗ ${pool.problem.text}`);
  const gateway = pool.gateway ? `gateway ${pool.gateway}` : 'no gateway';
  const dns = pool.pool.dns ? `  dns ${pool.pool.dns}` : '';
  const row = `${head}  ${gateway}${dns}  ${pool.leases.length} leased, ${pool.free} free of ${pool.size}`;
  return pool.iface.enabled ? line(row) : muted(`${row}  (interface down: it answers nobody)`);
}

/**
 * `show dhcp [<device>]` — who hands out addresses, who got which, who got
 * none and why. Of the whole drawing, or of what one device gives and takes.
 */
function showDhcp(topo: Topology, device?: NetworkDevice): TerminalLine[] {
  const dhcp = resolveDhcp(topo);
  const about = (deviceId: string | undefined) => device === undefined || deviceId === device.id;
  const pools = dhcp.pools.filter((pool) => about(pool.deviceId));
  const leases = dhcp.leases.filter((lease) => about(lease.deviceId) || about(lease.server.deviceId));
  const waiting = dhcp.unserved.filter((entry) => about(entry.deviceId) || (entry.server && about(entry.server.deviceId)));
  const warnings = dhcp.warnings.filter((_, index) => dhcp.rivals[index].some((pool) => about(pool.deviceId)));

  if (pools.length === 0 && leases.length === 0 && waiting.length === 0) {
    if (!device) {
      return [
        muted('no DHCP in the drawing: no interface hands out addresses, no card asks for one'),
        muted('  hand out addresses: interface <n> pool <first> to <last> on <router>'),
        muted('  ask for one:        interface <name> dhcp on <device>'),
      ];
    }
    const lines = [muted(`${device.label} hands out no addresses and asks for none`)];
    if (servesDhcp(device)) {
      lines.push(muted(`  hand out addresses: interface <n> pool <first> to <last> on ${device.label}`));
    }
    const card = isL3Capable(device) ? undefined : device.nics?.[0];
    if (card) lines.push(muted(`  ask for one:        interface ${card.name} dhcp on ${device.label}`));
    return lines;
  }

  const card = (deviceId: string, nicId: string) => {
    const owner = topo.devices.find((d) => d.id === deviceId);
    return `${owner?.label ?? deviceId} ${owner?.nics?.find((nic) => nic.id === nicId)?.name ?? nicId}`;
  };
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const lines = [
    heading(
      device
        ? `DHCP of ${device.label}`
        : `DHCP — ${count(pools.length, 'pool')}, ${count(leases.length, 'lease')}`
    ),
  ];
  if (pools.length > 0) {
    lines.push(heading('POOLS'));
    lines.push(...pools.map(poolLine));
  }
  if (leases.length > 0) {
    lines.push(heading('LEASES'));
    for (const lease of leases) {
      const from = poolAt(dhcp, lease.server)?.name ?? lease.server.deviceId;
      lines.push(line(`  ${lease.ip.padEnd(16)} ${card(lease.deviceId, lease.nicId).padEnd(24)} from ${from}`));
    }
  }
  if (waiting.length > 0) {
    lines.push(heading('WITHOUT AN ADDRESS'));
    for (const entry of waiting) lines.push(err(`  ✗ ${card(entry.deviceId, entry.nicId)}: ${entry.reason}`));
  }
  for (const warning of warnings) lines.push(muted(`  warning: ${warning}`));
  lines.push(muted('  leases are worked out from the drawing: nothing is renewed, nothing is relayed to another network'));
  return lines;
}

/** The records of a server, numbered as `remove record <n>` counts them */
function recordLines(d: NetworkDevice): TerminalLine[] {
  const read = dnsRecordsOf(d);
  return (d.dnsRecords ?? []).map((record, index) => {
    const row = `  ${String(index + 1).padStart(2)}  ${record.name.padEnd(32)} ${record.address}`;
    // A record the engine refuses: say so instead of hiding it
    return read.includes(record) ? line(row) : err(`${row}  ✗ not a host name and an address: ignored`);
  });
}

/**
 * What a card says about names: the DNS server it asks and where that came
 * from, or that it asks nobody. `d` is a device of `view()`, `used` the card
 * the device asks through.
 */
function cardDnsLine(
  topo: Topology,
  dhcp: DhcpResolution,
  d: NetworkDevice,
  nic: NetworkInterfaceCard,
  used: NetworkInterfaceCard | undefined
): TerminalLine {
  const lease = leaseOf(dhcp, d.id, nic.id);
  const pool = lease ? poolAt(dhcp, lease.server) : undefined;
  if (!nic.dns) {
    const why = !nic.dhcp
      ? ''
      : lease
        ? `: the pool of ${pool?.name ?? lease.server.deviceId} hands out no DNS server`
        : ': it has no lease';
    return muted(`  ${nic.name}: asks nobody${why}`);
  }
  const owner = topo.devices.find((other) => ownedAddresses(other).includes(nic.dns ?? ''));
  const who = owner ? owner.label : 'no device has it';
  const leased = lease ? `, handed out with its lease by ${pool?.name ?? lease.server.deviceId}` : '';
  const row = `  ${nic.name}: asks ${nic.dns} (${who})${leased}`;
  if (nic === used) return line(row);
  return muted(`${row}  (not asked: ${nic.enabled ? `${used?.name} comes first` : 'the card is disabled'})`);
}

const DNS_LIMITS = '  a name is looked up each time it is used: no cache, no second server, no forwarding to another server';

/**
 * `show dns [<device>]` — the names a server answers for, and the DNS
 * server each card asks. Of the whole drawing, or of one device.
 */
function showDns(topo: Topology, device?: NetworkDevice): TerminalLine[] {
  const dhcp = resolveDhcp(topo);

  if (device) {
    const cards = device.nics ?? [];
    const lines = [heading(`DNS of ${device.label}`)];
    if (servesDns(device)) {
      lines.push(heading('RECORDS (it answers for these names, and for no other)'));
      const records = recordLines(device);
      lines.push(...(records.length > 0 ? records : [muted(`  none yet: add record <name> <address> on ${device.label}`)]));
    }
    if (cards.length === 0) {
      lines.push(muted(`  ${device.label} has no network card: it asks no DNS server`));
      return lines;
    }
    const used = dnsCardOf(device);
    lines.push(...cards.map((nic) => cardDnsLine(topo, dhcp, device, nic, used)));
    const first = cards[0];
    if (!used && !first.dhcp) {
      lines.push(muted(`  name a DNS server: interface ${first.name} dns <address> on ${device.label}`));
    }
    lines.push(muted(DNS_LIMITS));
    return lines;
  }

  const servers = topo.devices.filter((d) => servesDns(d) && (d.dnsRecords ?? []).length > 0);
  // Every device that asks somebody, with the card it asks through
  const asking = topo.devices.flatMap((d) => {
    const card = dnsCardOf(d);
    return card ? [{ d, card }] : [];
  });
  if (servers.length === 0 && asking.length === 0) {
    return [
      muted('no DNS in the drawing: no server keeps records, no card names a DNS server'),
      muted('  keep a name:        add record <name> <address> on <server>'),
      muted('  name a DNS server:  interface <name> dns <address> on <device>'),
    ];
  }
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const records = servers.reduce((sum, d) => sum + (d.dnsRecords ?? []).length, 0);
  const lines = [heading(`DNS — ${count(servers.length, 'server')}, ${count(records, 'record')}`)];
  for (const server of servers) {
    lines.push(heading(`RECORDS of ${server.label} (${primaryAddress(server) || 'no address'})`));
    lines.push(...recordLines(server));
  }
  if (asking.length > 0) {
    lines.push(heading('WHO ASKS WHOM'));
    for (const { d, card } of asking) {
      const leased = card.dhcp ? '  (with its lease)' : '';
      lines.push(line(`  ${`${d.label} ${card.name}`.padEnd(24)} ${card.dns}${leased}`));
    }
  }
  lines.push(muted(DNS_LIMITS));
  return lines;
}

function runShow(what: ShowTarget, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  if (what === 'failures') return showFailures();
  const topo = view();
  if (what === 'devices') return showDevices(topo);
  if (what === 'vlans') return showVlans(topo);

  // Remaining targets accept/require a device (context as fallback)
  let device: NetworkDevice | undefined;
  if (deviceQuery) {
    const res = resolveOrError(deviceQuery, topo);
    if ('errorLines' in res) return res.errorLines;
    device = res.device;
  } else {
    device = contextDevice(context, topo);
  }

  if (what === 'connections') return showConnections(topo, device);
  if (what === 'spanning-tree') return showSpanningTree(topo, device);
  if (what === 'dhcp') return showDhcp(topo, device);
  if (what === 'dns') return showDns(topo, device);
  if (!device) return [err(`specify a device: "show ${what} <device>" — or enter a context with "use <device>"`)];
  if (what === 'config') return showConfig(topo, device);
  if (what === 'ports') return showPorts(topo, device);
  if (what === 'interfaces') return showInterfaces(topo, device);
  if (what === 'ip') return showIp(topo, device);
  if (what === 'routes') return showRoutes(topo, device);
  if (what === 'rules') return showRules(device);
  if (what === 'nat') return showNat(device);
  return showNeighbors(topo, device);
}

/* ── configuration commands ───────────────────────────────────────────── */

/** "  warning: 10.0.0.1 is also the address of R2" when another device has it */
function duplicateAddressWarning(ip: string, device: NetworkDevice, topo: Topology): TerminalLine[] {
  const other = topo.devices.find((d) => d.id !== device.id && ownedAddresses(d).includes(ip));
  return other ? [muted(`  warning: ${ip} is also the address of ${other.label}`)] : [];
}

/** What `set` answers, and the context after it: a device renamed inside `use` is still the one used */
function runSet(
  property: 'ip' | 'gateway' | 'subnet' | 'name',
  deviceQuery: string | undefined,
  value: string,
  context: TerminalContext
): { lines: TerminalLine[]; context: TerminalContext } {
  const found = targetDevice(deviceQuery, context, `set ${property} of <device> to <value>`);
  if ('errorLines' in found) return { lines: found.errorLines, context };
  const { device, topo } = found;

  if (property === 'name') {
    if (isNameTaken(value, topo.devices, device.id)) {
      return { lines: [err(`the name "${value}" is taken by another device: choose another one`)], context };
    }
    const inside = contextDevice(context, topo)?.id === device.id;
    useNetworkStore.getState().updateDevice(device.id, { label: value });
    return {
      lines: [ok(`${device.label} renamed to "${value}"`)],
      context: inside ? { deviceLabel: value.trim() } : context,
    };
  }

  return { lines: setAddressing(property, value, device, topo), context };
}

/** A mask as text: dotted (255.255.255.0) or a prefix (/24), as the dotted one; undefined when it is neither */
function asMask(text: string): string | undefined {
  const value = text.trim();
  const prefix = /^\/\d{1,2}$/.test(value) ? Number(value.slice(1)) : maskToPrefix(value);
  return prefix !== undefined && prefix <= 32 ? prefixToMask(prefix) : undefined;
}

/** `set ip|gateway|subnet` on a device found */
function setAddressing(
  property: 'ip' | 'gateway' | 'subnet',
  value: string,
  device: NetworkDevice,
  topo: Topology
): TerminalLine[] {
  if ((property === 'ip' || property === 'gateway') && !isValidIP(value)) {
    return [err(`"${value}" is not a valid IPv4 address`)];
  }
  if (property === 'subnet') {
    const mask = asMask(value);
    if (mask === undefined) {
      return [err(`"${value}" is not a valid subnet mask`), muted('  write it as 255.255.255.0 or as /24')];
    }
    value = mask;
  }

  // A device with NICs is addressed through them: the engine reads the NIC,
  // and the device-level field is only its mirror. Write the primary NIC (the
  // one the Inspector shows as the device addressing), otherwise the change
  // would not reach the simulation.
  const updates: Partial<NetworkDevice> = { [property]: value };
  const primaryNic = device.nics?.[0];
  // A first card on DHCP: mask and gateway come with the lease, and an
  // address written by hand takes the card off DHCP
  const wasOnDhcp = primaryNic?.dhcp === true;
  if (wasOnDhcp && property !== 'ip') {
    return [
      err(`${device.label} takes its address from DHCP: its ${property} comes with the lease`),
      muted(`  to write its address by hand: set ip of ${device.label} to <address>`),
    ];
  }
  if (device.nics && primaryNic) {
    updates.nics = device.nics.map((nic, index) => {
      if (index !== 0) return nic;
      // (a card that was on DHCP kept no mask of its own: /24 until one is set)
      return wasOnDhcp
        ? { ...without(nic, 'dhcp'), ip: value, subnet: DEFAULT_MASK }
        : { ...nic, [property]: value };
    });
    // The pool of the card hands out its network: it must still fit it, as
    // for "interface … ip" (the gateway is no business of the pool)
    if (property !== 'gateway') {
      const after: NetworkDevice = { ...device, ...updates };
      const key = listInterfaces(device).find((iface) => iface.kind === 'nic' && iface.nic.id === primaryNic.id)?.key;
      const refused = key ? poolRefusal(after, key, primaryNic.name || primaryNic.id) : undefined;
      if (refused) return refused;
    }
  }
  useNetworkStore.getState().updateDevice(device.id, updates);
  const lines = [ok(`${device.label}: ${property} set to ${value}`)];
  if (wasOnDhcp) {
    lines.push(muted(`  ${device.label} no longer takes its address from DHCP: mask ${DEFAULT_MASK}, no gateway yet`));
  }
  if (property === 'ip') lines.push(...duplicateAddressWarning(value, device, topo));
  if (property === 'gateway' && isL3Capable(device)) {
    lines.push(muted(`  the gateway of a router is its default route — "show routes ${device.label}"`));
  }
  return lines;
}

function runVlan(action: 'add' | 'remove', vlanId: number, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(
    deviceQuery,
    context,
    `${action} vlan ${vlanId} ${action === 'add' ? 'to' : 'from'} <device>`
  );
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  const current = device.vlan ?? [];

  if (action === 'add') {
    if (current.includes(vlanId)) return [muted(`${device.label} is already a member of VLAN ${vlanId}`)];
    const next = [...current, vlanId].sort((a, b) => a - b);
    useNetworkStore.getState().updateDevice(device.id, { vlan: next });
    return [ok(`${device.label}: added to VLAN ${vlanId} (now [${next.join(', ')}])`)];
  }
  if (!current.includes(vlanId)) return [muted(`${device.label} is not a member of VLAN ${vlanId}`)];
  const next = current.filter((v) => v !== vlanId);
  useNetworkStore.getState().updateDevice(device.id, { vlan: next });
  return [ok(`${device.label}: removed from VLAN ${vlanId}${next.length > 0 ? ` (now [${next.join(', ')}])` : ' (no VLANs left — untagged)'}`)];
}

function runConnect(action: 'connect' | 'disconnect', aQuery: string, bQuery: string): TerminalLine[] {
  const topo = snapshot();
  const resA = resolveOrError(aQuery, topo);
  if ('errorLines' in resA) return resA.errorLines;
  const resB = resolveOrError(bQuery, topo);
  if ('errorLines' in resB) return resB.errorLines;
  const [a, b] = [resA.device, resB.device];
  if (a.id === b.id) return [err('cannot connect a device to itself')];

  const existing = topo.connections.find(
    (c) => (c.source === a.id && c.target === b.id) || (c.source === b.id && c.target === a.id)
  );

  if (action === 'connect') {
    if (existing) return [muted(`${a.label} and ${b.label} are already connected`)];
    useNetworkStore.getState().addConnection({ source: a.id, target: b.id });

    // Report the interface the store bound each end to
    const created = useNetworkStore
      .getState()
      .connections.filter((c) => c.source === a.id && c.target === b.id)
      .pop();
    const ifaceA = created ? boundInterface(created, a, 'source') : undefined;
    const ifaceB = created ? boundInterface(created, b, 'target') : undefined;
    const lines = [
      ok(`connected ${a.label} (${ifaceA?.label ?? 'unbound'}) ↔ ${b.label} (${ifaceB?.label ?? 'unbound'})`),
    ];
    for (const [device, iface] of [
      [a, ifaceA],
      [b, ifaceB],
    ] as const) {
      if (iface) continue;
      if (requiresExplicitBinding(device)) {
        // (with a rule switched on, what comes in by an end with no zone needs a rule)
        const blocks = deniesTheRest(device.firewallRules ?? [])
          ? ', and what comes in by it is blocked unless a rule allows it'
          : '';
        lines.push(
          muted(
            `  ${device.label} has security zones, so the port of a new link is chosen by hand ` +
              '(right click on the link, Edit link, Interfaces): until then that end is not bound, per-port rules are skipped there' +
              blocks
          )
        );
        continue;
      }
      const reason = listInterfaces(device).length === 0 ? 'has no interfaces' : 'has no free interface';
      lines.push(muted(`  ${device.label} ${reason}: that end is not bound, per-port rules are skipped there`));
    }
    return lines;
  }
  if (!existing) return [muted(`${a.label} and ${b.label} are not connected`)];
  useNetworkStore.getState().removeConnection(existing.id);
  return [ok(`disconnected ${a.label} ↔ ${b.label}`)];
}

/** What a setting of `link` says it did: `medium fibre`, `length 600 km`, `delay 7.0ms written by hand` */
function linkSettingText(setting: LinkSetting): string {
  switch (setting.what) {
    case 'medium':
      return setting.medium === null ? 'medium automatic' : `medium ${MEDIUM_WORDS[setting.medium]}`;
    case 'length':
      return setting.metres === null ? 'no length' : `length ${formatLength(setting.metres)}`;
    case 'delay':
      return setting.ms === null ? 'delay worked out' : `delay ${formatMs(setting.ms)}ms written by hand`;
  }
}

/**
 * `link <A> to <B> medium … length … delay …`: the cable of the link between
 * two devices, and the time it takes now. The link is found by its two ends,
 * whichever was drawn first; two devices joined by more than one cable are
 * set in the window of the link.
 */
function runLinkSet(aQuery: string, bQuery: string, settings: LinkSetting[]): TerminalLine[] {
  const topo = snapshot();
  const resA = resolveOrError(aQuery, topo);
  if ('errorLines' in resA) return resA.errorLines;
  const resB = resolveOrError(bQuery, topo);
  if ('errorLines' in resB) return resB.errorLines;
  const [a, b] = [resA.device, resB.device];
  if (a.id === b.id) return [err('a link joins two devices: name the other end')];

  const links = topo.connections.filter(
    (c) => (c.source === a.id && c.target === b.id) || (c.source === b.id && c.target === a.id)
  );
  if (links.length === 0) {
    return [err(`${a.label} and ${b.label} are not connected`), muted(`  connect them first: connect ${a.label} to ${b.label}`)];
  }
  if (links.length > 1) {
    return [
      err(`${links.length} links join ${a.label} and ${b.label}: the terminal cannot tell which one you mean`),
      muted('  set it in the window of the link: right click on it, Edit link'),
    ];
  }

  const updates: Partial<NetworkConnection> = {};
  for (const setting of settings) {
    if (setting.what === 'medium') updates.medium = setting.medium ?? undefined;
    if (setting.what === 'length') {
      // (a length is kept to the millimetre: 1.1 km is 1100 m, not 1100.0000000000002)
      const metres = setting.metres === null ? undefined : Math.round(setting.metres * 1000) / 1000;
      if (metres !== undefined && !isLinkLength(metres)) {
        return [err('a cable is longer than 0 m, and at most 40000 km long: length 600 km, length 80 m')];
      }
      updates.lengthM = metres;
    }
    if (setting.what === 'delay') {
      if (setting.ms !== null && !isLinkDelay(setting.ms)) {
        return [err(`a delay written on a link is from 0 to ${LINK_DELAY_MAX_MS} ms, one way`)];
      }
      updates.delayMs = setting.ms ?? undefined;
    }
  }

  const [link] = links;
  useNetworkStore.getState().updateConnection(link.id, updates);
  const delay = linkDelay({ ...link, ...updates }, a.id === link.source ? a : b, a.id === link.source ? b : a);
  const lines = [
    ok(`${a.label} ↔ ${b.label}: ${settings.map(linkSettingText).join(', ')}`),
    muted(`  one way: ${formatMs(delay.ms)}ms (${describeLinkDelay(delay)})`),
  ];
  // (what is set but does not count, while a delay is written)
  if (delay.written && settings.some((setting) => setting.what !== 'delay')) {
    lines.push(muted('  the delay written by hand takes the place of medium and length: "delay auto" to work them in'));
  }
  return lines;
}

function runPort(action: 'enable' | 'disable', portId: number, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `${action} port ${portId} on <device>`);
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;

  if (!device.ports || device.ports.length === 0) return [err(`${device.label} has no configurable ports`)];
  const port = device.ports.find((p) => p.id === portId);
  if (!port) return [err(`${device.label} has no port ${portId} (ports 1-${device.ports.length})`)];
  const enabled = action === 'enable';
  if (port.enabled === enabled) return [muted(`port ${portId} on ${device.label} is already ${enabled ? 'up' : 'down'}`)];

  const ports = device.ports.map((p) => (p.id === portId ? { ...p, enabled } : p));
  useNetworkStore.getState().updateDevice(device.id, { ports });
  return [ok(`port ${portId} on ${device.label} is now ${enabled ? 'up' : 'down'}`)];
}

/* ── interfaces ───────────────────────────────────────────────────────── */

/** The port (by number) or NIC (by name or id) the user means */
function findInterface(device: NetworkDevice, id: string): CabledInterface | undefined {
  const interfaces = listInterfaces(device).filter((i): i is CabledInterface => i.kind !== 'sub');
  if (/^\d+$/.test(id)) {
    const port = interfaces.find((i) => i.kind === 'port' && i.port.id === parseInt(id, 10));
    if (port) return port;
  }
  const lower = id.toLowerCase();
  return interfaces.find(
    (i) => i.kind === 'nic' && (i.nic.name.toLowerCase() === lower || i.nic.id.toLowerCase() === lower)
  );
}

/** "ports 1-8" / "eth0, eth1", for "no such interface" errors */
function interfaceNames(device: NetworkDevice): string {
  const parts: string[] = [];
  const ports = device.ports ?? [];
  if (ports.length > 0) parts.push(`ports ${ports[0].id}-${ports[ports.length - 1].id}`);
  const nics = (device.nics ?? []).map((nic) => nic.name);
  if (nics.length > 0) parts.push(nics.join(', '));
  return parts.length > 0 ? parts.join(', ') : 'none';
}

/** Copy of `source` without the given keys */
function without<T extends object>(source: T, ...keys: Array<keyof T>): T {
  const copy = { ...source };
  for (const key of keys) delete copy[key];
  return copy;
}

/** The device with one of its ports as given; nothing is written */
function withPort(device: NetworkDevice, port: Port): NetworkDevice {
  return { ...device, ports: (device.ports ?? []).map((p) => (p.id === port.id ? port : p)) };
}

/** The device with one of its cards as given; nothing is written */
function withNic(device: NetworkDevice, nic: NetworkInterfaceCard): NetworkDevice {
  return { ...device, nics: (device.nics ?? []).map((n) => (n.id === nic.id ? nic : n)) };
}

function savePort(device: NetworkDevice, port: Port): void {
  useNetworkStore.getState().updateDevice(device.id, { ports: withPort(device, port).ports });
}

function saveNic(device: NetworkDevice, nic: NetworkInterfaceCard): void {
  useNetworkStore.getState().updateDevice(device.id, { nics: withNic(device, nic).nics });
}

/** The device with one of its sub-interfaces changed; nothing is written */
function withSub(device: NetworkDevice, iface: SubInterfaceView, change: (sub: SubInterface) => SubInterface): NetworkDevice {
  const ports = (device.ports ?? []).map((p) =>
    p.id === iface.port.id
      ? { ...p, subinterfaces: (p.subinterfaces ?? []).map((s) => (s.vlan === iface.vlan ? change(s) : s)) }
      : p
  );
  return { ...device, ports };
}

/** Change one sub-interface of the device (its port saves it with the rest) */
function saveSub(device: NetworkDevice, iface: SubInterfaceView, change: (sub: SubInterface) => SubInterface): void {
  useNetworkStore.getState().updateDevice(device.id, { ports: withSub(device, iface, change).ports });
}

/**
 * Why the DHCP pool of an interface would not work once the device is as in
 * `after` (the address of the interface changed or taken away), in the words
 * `interface … pool` refuses a pool with, and how to go on; undefined when it
 * has no pool, or its pool still fits
 */
function poolRefusal(after: NetworkDevice, key: string, ifaceId: string): TerminalLine[] | undefined {
  const iface = listInterfaces(after).find((candidate) => candidate.key === key);
  const pool = iface ? poolOf(iface) : undefined;
  if (!iface || !pool || isBlankPool(pool)) return undefined;
  const problem = poolProblem(after, iface, tidyPool(pool));
  if (!problem) return undefined;
  return [
    err(problem.text),
    muted(`  change the pool first, or take it away: interface ${ifaceId} pool none on ${after.label}`),
  ];
}

/** Keep the pool of an interface, whatever it is: a port, a sub-interface, a card; none takes it away */
function savePool(device: NetworkDevice, iface: DeviceInterface, pool: DhcpPool | undefined): void {
  if (iface.kind === 'port') savePort(device, pool ? { ...iface.port, dhcpServer: pool } : without(iface.port, 'dhcpServer'));
  else if (iface.kind === 'sub') {
    saveSub(device, iface, (sub) => (pool ? { ...sub, dhcpServer: pool } : without(sub, 'dhcpServer')));
  } else saveNic(device, pool ? { ...iface.nic, dhcpServer: pool } : without(iface.nic, 'dhcpServer'));
}

/** The port and the VLAN of an interface written `1.10`; undefined for anything else */
function subInterfaceId(text: string): { portId: number; vlan: number } | undefined {
  const match = /^(\d+)\.(\d+)$/.exec(text.trim());
  return match ? { portId: Number(match[1]), vlan: Number(match[2]) } : undefined;
}

/**
 * Why sub-interfaces cannot be made on this device, or the port they would be
 * on, as lines; undefined when they can
 */
function subinterfaceRefusal(device: NetworkDevice, id: { portId: number; vlan: number }): TerminalLine[] | undefined {
  if (!isL3Capable(device)) {
    return [
      err(`${device.label} is a ${device.type}: sub-interfaces belong to the ports of a router or a firewall`),
      ...(isSwitchLike(device)
        ? [muted(`  a switch carries VLANs on a trunk: interface <n> trunk <vlans> on ${device.label}`)]
        : []),
    ];
  }
  if (!device.ports?.some((p) => p.id === id.portId)) {
    return [err(`${device.label} has no port ${id.portId} (it has: ${interfaceNames(device)}): a sub-interface is a VLAN on a port`)];
  }
  if (id.vlan < 1 || id.vlan > 4094) return [err(`VLAN id must be a number from 1 to 4094, got "${id.vlan}"`)];
  return undefined;
}

/** The device with an empty sub-interface added on its port, as it will be once a setting makes it */
function withSubinterface(device: NetworkDevice, id: { portId: number; vlan: number }): NetworkDevice {
  const ports = (device.ports ?? []).map((p) =>
    p.id === id.portId ? { ...p, subinterfaces: [...(p.subinterfaces ?? []), { vlan: id.vlan }] } : p
  );
  return { ...device, ports };
}

/** `add interface <port>.<vlan> on <router>`: make a sub-interface, with no address yet */
function runSubinterfaceAdd(ifaceId: string, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `add interface ${ifaceId} on <router>`);
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  const id = subInterfaceId(ifaceId);
  if (!id) return [err(`a sub-interface is written <port>.<vlan>, as 1.10`)];
  const refused = subinterfaceRefusal(device, id);
  if (refused) return refused;
  const name = `port ${id.portId}.${id.vlan} on ${device.label}`;
  if (subInterfaceAt(device, id.portId, id.vlan)) return [muted(`${name} exists already`)];
  const draft = withSubinterface(device, id);
  useNetworkStore.getState().updateDevice(device.id, { ports: draft.ports });
  return [
    ok(`${name} created: VLAN ${id.vlan} on port ${id.portId}`),
    muted(`  it has no address yet: interface ${ifaceId} ip <address>/<prefix> on ${device.label}`),
  ];
}

/** `remove interface <port>.<vlan> from <router>` */
function runSubinterfaceRemove(ifaceId: string, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `remove interface ${ifaceId} from <router>`);
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  const id = subInterfaceId(ifaceId);
  if (!id) return [err(`a sub-interface is written <port>.<vlan>, as 1.10`)];
  const refused = subinterfaceRefusal(device, id);
  if (refused) return refused;
  const name = `port ${id.portId}.${id.vlan} on ${device.label}`;
  const port = device.ports?.find((p) => p.id === id.portId);
  const remaining = (port?.subinterfaces ?? []).filter((sub) => sub.vlan !== id.vlan);
  if (remaining.length === (port?.subinterfaces ?? []).length) {
    return [muted(`${device.label} has no interface ${id.portId}.${id.vlan}`)];
  }
  const ports = (device.ports ?? []).map((p) =>
    p.id === id.portId ? { ...without(p, 'subinterfaces'), ...(remaining.length > 0 ? { subinterfaces: remaining } : {}) } : p
  );
  useNetworkStore.getState().updateDevice(device.id, { ports });
  const lines = [ok(`${name} removed`)];
  // A forward that publishes its address has nothing to publish now
  (device.portForwards ?? []).forEach((forward, index) => {
    if (forward.port === id.portId && forward.vlan === id.vlan) {
      lines.push(muted(`  warning: forward ${index + 1} publishes it: remove forward ${index + 1} from ${device.label}`));
    }
  });
  return lines;
}

/**
 * `interface <port>.<vlan> <setting> on <router>`: a sub-interface. The first
 * setting makes it, when its port is there; the settings that take something
 * away do not. It has what a port of a router has: a state, an address, a
 * zone, NAT and a DHCP pool.
 */
function runSubinterface(
  device: NetworkDevice,
  topo: Topology,
  id: { portId: number; vlan: number },
  ifaceId: string,
  setting: InterfaceSetting
): TerminalLine[] {
  const refused = subinterfaceRefusal(device, id);
  if (refused) return refused;
  const name = `port ${id.portId}.${id.vlan} on ${device.label}`;
  const port = device.ports?.find((p) => p.id === id.portId) as Port;

  // What it is not: refused without making it
  switch (setting.what) {
    case 'gateway':
      return [
        err(`${name} is a sub-interface: it has no gateway of its own`),
        muted(`  the default route of ${device.label} is: set gateway of ${device.label} to <address>`),
      ];
    case 'dns':
      return [err(`${name} is a sub-interface: a DNS server is named on a network card`)];
    case 'dhcp':
      return [
        err(`DHCP gives an address to the network cards of end devices: ${name} gets its own by hand`),
        muted(`  to hand out addresses from it: interface ${ifaceId} pool <first> to <last> on ${device.label}`),
      ];
    case 'access':
    case 'trunk':
    case 'no-vlan':
      return [err(`${name} is one VLAN of its port: VLANs are set on the ports of a switch`)];
    case 'native':
      return [err(`a native VLAN is set on a trunk port of a switch: ${device.label} is a ${device.type}`)];
    default:
      break;
  }

  // What is not there to take something away from
  const existing = subInterfaceAt(device, id.portId, id.vlan);
  const takesAway =
    (setting.what === 'ip' && setting.address === null) ||
    (setting.what === 'zone' && setting.zone === null) ||
    (setting.what === 'nat' && !setting.on) ||
    (setting.what === 'pool' && setting.pool === null);
  if (!existing && takesAway) {
    return [
      err(`${device.label} has no interface ${id.portId}.${id.vlan}`),
      muted(`  make it first: interface ${ifaceId} ip <address>/<prefix> on ${device.label}`),
    ];
  }

  // The device as it will be once the sub-interface is made: nothing is written until the setting is fine
  const draft = existing ? device : withSubinterface(device, id);
  const iface = subInterfaceAt(draft, id.portId, id.vlan);
  if (!iface) return [err(`${device.label} has no interface ${id.portId}.${id.vlan}`)];
  const made = existing
    ? []
    : [muted(`  ${name} is new: VLAN ${id.vlan} on port ${id.portId}, its frames leave the port tagged`)];

  switch (setting.what) {
    case 'state': {
      const was = iface.sub.enabled !== false;
      if (existing && was === setting.up) {
        return [
          muted(`${name} is already ${setting.up ? 'up' : 'down'}${setting.up && !port.enabled ? `, but port ${port.id} is down` : ''}`),
        ];
      }
      // (as the window keeps it: up is the state it has when nothing is written)
      saveSub(draft, iface, (sub) => (setting.up ? without(sub, 'enabled') : { ...sub, enabled: false }));
      return [
        ok(`${name} is now ${setting.up ? 'up' : 'down'}`),
        ...(setting.up && !port.enabled ? [muted(`  port ${port.id} on ${device.label} is down: it answers nobody until it is up`)] : []),
        ...made,
      ];
    }

    case 'ip': {
      if (setting.address === null) {
        // (a pool hands out the network of its interface: with no address it has none)
        const cleared = (sub: SubInterface) => without(sub, 'ip', 'subnet');
        const refused = poolRefusal(withSub(draft, iface, cleared), iface.key, ifaceId);
        if (refused) return refused;
        saveSub(draft, iface, cleared);
        return [ok(`${name} has no address now`)];
      }
      if (!isValidIP(setting.address)) return [err(`"${setting.address}" is not a valid IPv4 address`)];
      const subnet = setting.prefix !== undefined ? prefixToMask(setting.prefix) : iface.subnet || DEFAULT_MASK;
      // Its network must be its own: not one another interface of the device is on
      const address: SubInterface = { ...iface.sub, ip: setting.address, subnet };
      const after = withSub(draft, iface, () => address);
      const ports = after.ports ?? [];
      const changed = ports.find((p) => p.id === id.portId) as Port;
      const index = (changed.subinterfaces ?? []).findIndex((s) => s.vlan === id.vlan);
      const problems = subinterfaceProblems(device.type, ports, changed, index, device.nics ?? [], dictionaryOf('en'));
      const problem = problems.address ?? problems.overlap;
      if (problem) return [err(problem)];
      // and its pool must still fit it
      const refused = poolRefusal(after, iface.key, ifaceId);
      if (refused) return refused;
      saveSub(draft, iface, () => address);
      return [
        ok(`${name}: ${setting.address} / ${subnet}`),
        ...duplicateAddressWarning(setting.address, device, topo),
        ...made,
      ];
    }

    case 'zone': {
      if (!device.type.toLowerCase().includes('firewall')) {
        return [err(`security zones are set on the ports of a firewall: ${device.label} is a ${device.type}`)];
      }
      if (setting.zone === null) {
        saveSub(draft, iface, (sub) => without(sub, 'securityZone'));
        return [ok(`${name} is in no security zone now`)];
      }
      const zone = setting.zone;
      saveSub(draft, iface, (sub) => ({ ...sub, securityZone: zone }));
      return [ok(`${name} is now in zone ${zone}`), ...made];
    }

    case 'nat': {
      const doing = iface.sub.nat === true;
      if (existing && doing === setting.on) {
        return [muted(`${name} ${doing ? 'already does NAT' : 'does no NAT already'}`)];
      }
      if (!setting.on) {
        saveSub(draft, iface, (sub) => without(sub, 'nat'));
        return [ok(`${name} no longer does NAT: what leaves by it keeps its own address`)];
      }
      saveSub(draft, iface, (sub) => ({ ...sub, nat: true }));
      if (!isValidIP(iface.ip)) {
        return [
          ok(`${name} now does NAT`),
          muted(`  it has no address yet: nothing is translated until it has one (interface ${ifaceId} ip <address>)`),
          ...made,
        ];
      }
      return [ok(`${name} now does NAT: what leaves by it takes the address ${iface.ip}`), ...made];
    }

    case 'pool': {
      const lines = runPool(draft, topo, iface, name, setting.pool);
      return existing || lines[0]?.tone === 'error' ? lines : [...lines, ...made];
    }
  }
}

/** `1 address` / `100 addresses` */
function countAddresses(count: number): string {
  return `${count} address${count === 1 ? '' : 'es'}`;
}

/** What a card on DHCP has right now in the drawing, on a line of its own */
function leaseLine(deviceId: string, nicId: string): TerminalLine {
  const dhcp = resolveDhcp(snapshot());
  const lease = leaseOf(dhcp, deviceId, nicId);
  if (!lease) {
    return muted(`  warning: no address yet: ${unservedOf(dhcp, deviceId, nicId)?.reason ?? 'no lease'}`);
  }
  const from = poolAt(dhcp, lease.server)?.name ?? lease.server.deviceId;
  return muted(`  leased ${lease.ip} / ${lease.mask} gw ${lease.gateway || '-'}${dnsSuffix(lease.dns)} by ${from}`);
}

/**
 * What the other end of the cable of a trunk does with the frames of its
 * native VLAN, which cross untagged, when it does not keep them in that VLAN:
 * a port of a device that bridges and applies VLANs (a switch, or any device
 * the engine forwards through as one) that puts untagged frames in another
 * VLAN, or a router port with a sub-interface for that VLAN, which they now
 * miss (an untagged frame reaches the address of the port). Nothing when the
 * two ends agree, or when nothing is bound there.
 */
function nativeVlanAtOtherEnd(device: NetworkDevice, portKey: string, vlan: number, topo: Topology): TerminalLine[] {
  const link = interfaceLinks(device, topo.devices, topo.connections).get(portKey);
  const peer = link?.peer;
  const far = link?.peerInterface;
  if (!peer || far?.kind !== 'port') return [];
  const role = forwardingRole(peer);
  if (role === 'bridge') {
    if (!isVlanAware(peer)) return [];
    const mode = portVlanMode(far.port);
    const untagged = mode.kind === 'trunk' ? mode.native : mode.vlan;
    if (untagged === vlan) return [];
    return [
      muted(`  warning: ${far.label} on ${peer.label}, at the other end, puts untagged frames in VLAN ${untagged}: they change VLAN on this cable`),
    ];
  }
  if (role === 'router' && (far.port.subinterfaces ?? []).some((sub) => sub.vlan === vlan)) {
    return [
      muted(`  warning: VLAN ${vlan} now reaches ${peer.label} untagged, on the address of ${far.label}: sub-interface ${far.port.id}.${vlan} no longer gets it`),
    ];
  }
  return [];
}

function runInterface(
  ifaceId: string,
  setting: InterfaceSetting,
  deviceQuery: string | undefined,
  context: TerminalContext
): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `interface ${ifaceId} … on <device>`);
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;

  // `1.10`: the sub-interface of VLAN 10 on port 1
  const sub = subInterfaceId(ifaceId);
  if (sub) return runSubinterface(device, topo, sub, ifaceId, setting);

  const iface = findInterface(device, ifaceId);
  if (!iface) {
    return [err(`${device.label} has no interface "${ifaceId}" (it has: ${interfaceNames(device)})`)];
  }
  const name = `${iface.kind === 'port' ? iface.label : `interface ${iface.label}`} on ${device.label}`;

  switch (setting.what) {
    case 'state': {
      if (iface.enabled === setting.up) return [muted(`${name} is already ${setting.up ? 'up' : 'down'}`)];
      if (iface.kind === 'port') savePort(device, { ...iface.port, enabled: setting.up });
      else saveNic(device, { ...iface.nic, enabled: setting.up });
      return [ok(`${name} is now ${setting.up ? 'up' : 'down'}`)];
    }

    case 'ip': {
      if (iface.kind === 'port' && !isL3Capable(device)) {
        return [
          err(`${device.label} is a ${device.type}: its ports carry no address`),
          muted(`  its own address is set with: set ip of ${device.label} to <address>`),
        ];
      }
      // A card on DHCP has no address of its own to clear, and one written
      // by hand takes it off DHCP
      const wasOnDhcp = iface.kind === 'nic' && iface.nic.dhcp === true;
      // The pool of the interface hands out its network: it must still fit
      // it, or have it at all (`after` is the device once changed)
      const save = (after: NetworkDevice): TerminalLine[] | undefined => {
        const refused = poolRefusal(after, iface.key, ifaceId);
        if (refused) return refused;
        useNetworkStore.getState().updateDevice(device.id, iface.kind === 'port' ? { ports: after.ports } : { nics: after.nics });
        return undefined;
      };
      if (setting.address === null) {
        if (wasOnDhcp) {
          return [muted(`${name} takes its address from DHCP: "interface ${ifaceId} dhcp off" to stop`)];
        }
        const refused = save(
          iface.kind === 'port'
            ? withPort(device, without(iface.port, 'ip', 'subnet'))
            : withNic(device, { ...iface.nic, ip: '' })
        );
        return refused ?? [ok(`${name} has no address now`)];
      }
      if (!isValidIP(setting.address)) return [err(`"${setting.address}" is not a valid IPv4 address`)];
      // The mask: the prefix typed, else the one already there, else /24
      const subnet =
        setting.prefix !== undefined ? prefixToMask(setting.prefix) : iface.subnet || DEFAULT_MASK;
      let after: NetworkDevice;
      if (iface.kind === 'port') {
        // Its network must not be that of a sub-interface of the device
        after = withPort(device, { ...iface.port, ip: setting.address, subnet });
        const overlap = portOverlapsSubinterface(device.type, after.ports ?? [], iface.port.id, dictionaryOf('en'));
        if (overlap) return [err(overlap)];
      } else {
        after = withNic(device, { ...(wasOnDhcp ? without(iface.nic, 'dhcp') : iface.nic), ip: setting.address, subnet });
      }
      const refused = save(after);
      if (refused) return refused;
      return [
        ok(`${name}: ${setting.address} / ${subnet}`),
        ...(wasOnDhcp ? [muted(`  ${name} no longer takes its address from DHCP`)] : []),
        ...duplicateAddressWarning(setting.address, device, topo),
      ];
    }

    case 'gateway': {
      if (iface.kind === 'port') {
        return [
          err(`${name} is a port: ports have no gateway`),
          muted(`  the default route of ${device.label} is: set gateway of ${device.label} to <address>`),
        ];
      }
      if (iface.nic.dhcp) {
        return [
          err(`${name} takes its address from DHCP: the gateway comes with the lease`),
          muted('  it is the one of the pool: interface <n> pool <first> to <last> gateway <address> on <server>'),
        ];
      }
      if (setting.address === null) {
        saveNic(device, { ...iface.nic, gateway: '' });
        return [ok(`${name} has no gateway now`)];
      }
      if (!isValidIP(setting.address)) return [err(`"${setting.address}" is not a valid IPv4 address`)];
      saveNic(device, { ...iface.nic, gateway: setting.address });
      return [ok(`${name}: gateway ${setting.address}`)];
    }

    case 'dns': {
      if (iface.kind === 'port') {
        return [err(`${name} is a port: a DNS server is named on a network card`)];
      }
      if (iface.nic.dhcp) {
        return [
          err(`${name} takes its address from DHCP: the DNS server comes with the lease`),
          muted('  it is the one of the pool: interface <n> pool <first> to <last> dns <address> on <server>'),
        ];
      }
      if (setting.address === null) {
        if (!iface.nic.dns) return [muted(`${name} asks no DNS server already`)];
        saveNic(device, without(iface.nic, 'dns'));
        return [ok(`${name} asks no DNS server now`)];
      }
      if (!isValidIP(setting.address)) return [err(`"${setting.address}" is not a valid IPv4 address`)];
      if (iface.nic.dns === setting.address) return [muted(`${name} already asks ${setting.address}`)];
      saveNic(device, { ...iface.nic, dns: setting.address });
      return [ok(`${name}: DNS server ${setting.address}`)];
    }

    case 'access':
    case 'trunk':
    case 'no-vlan': {
      if (iface.kind !== 'port' || !isSwitchLike(device)) {
        return [err(`VLANs are set on the ports of a switch: ${device.label} is a ${device.type}`)];
      }
      const wasAware = isVlanAware(device);
      let port: Port;
      if (setting.what === 'access') {
        port = { ...without(iface.port, 'nativeVlan'), portType: 'access', vlan: setting.vlan };
      } else if (setting.what === 'trunk') {
        port =
          setting.vlans.length > 0
            ? { ...iface.port, portType: 'trunk', vlan: setting.vlans }
            : { ...without(iface.port, 'vlan'), portType: 'trunk' };
      } else {
        port = { ...without(iface.port, 'vlan', 'nativeVlan'), portType: 'access' };
      }
      savePort(device, port);

      const after = { ...device, ports: (device.ports ?? []).map((p) => (p.id === port.id ? port : p)) };
      const lines = [
        ok(
          setting.what === 'no-vlan'
            ? `${name} has no VLAN of its own now`
            : `${name} is now ${describePortVlan(portVlanMode(port))}`
        ),
      ];
      if (!wasAware && isVlanAware(after)) {
        lines.push(muted(`  ${device.label} now applies VLANs port by port: the ports you did not set are in VLAN 1`));
      } else if (wasAware && !isVlanAware(after)) {
        lines.push(muted(`  no port of ${device.label} has a VLAN any more: it forwards everything as it comes`));
      }
      return lines;
    }

    case 'native': {
      if (iface.kind !== 'port' || !isSwitchLike(device)) {
        return [err(`a native VLAN is set on a trunk port of a switch: ${device.label} is a ${device.type}`)];
      }
      const mode = portVlanMode(iface.port);
      if (mode.kind !== 'trunk') {
        return [
          err(`${name} is an access port: a native VLAN is the VLAN a trunk carries untagged`),
          muted(`  make it a trunk first: interface ${ifaceId} trunk <vlans>|all on ${device.label}`),
        ];
      }
      // VLAN 1 is what a trunk has when it names none
      const vlan = setting.vlan === null || setting.vlan === 1 ? 1 : setting.vlan;
      if (mode.native === vlan) return [muted(`${name}: the native VLAN is ${vlan} already`)];
      const port = vlan === 1 ? without(iface.port, 'nativeVlan') : { ...iface.port, nativeVlan: vlan };
      savePort(device, port);

      const after = { ...device, ports: (device.ports ?? []).map((p) => (p.id === port.id ? port : p)) };
      const lines = [ok(`${name}: native VLAN is now ${vlan}${vlan === 1 ? ' (the default)' : ''}`)];
      if (mode.vlans.length > 0 && !mode.vlans.includes(vlan)) {
        lines.push(muted(`  warning: VLAN ${vlan} is not in the list of the trunk: untagged frames of it are not carried`));
      }
      if (!isVlanAware(device) && isVlanAware(after)) {
        lines.push(muted(`  ${device.label} now applies VLANs port by port: the ports you did not set are in VLAN 1`));
      } else if (isVlanAware(device) && !isVlanAware(after)) {
        lines.push(muted(`  no port of ${device.label} has a VLAN any more: it forwards everything as it comes`));
      }
      lines.push(...nativeVlanAtOtherEnd(after, iface.key, vlan, topo));
      return lines;
    }

    case 'zone': {
      if (iface.kind !== 'port' || !device.type.toLowerCase().includes('firewall')) {
        return [err(`security zones are set on the ports of a firewall: ${device.label} is a ${device.type}`)];
      }
      if (setting.zone === null) {
        savePort(device, without(iface.port, 'securityZone'));
        return [ok(`${name} is in no security zone now`)];
      }
      savePort(device, { ...iface.port, securityZone: setting.zone });
      return [ok(`${name} is now in zone ${setting.zone}`)];
    }

    case 'nat': {
      if (iface.kind !== 'port' || !isL3Capable(device)) {
        return [err(`NAT is set on the ports of a router or a firewall: ${device.label} is a ${device.type}`)];
      }
      const doing = iface.port.nat === true;
      if (doing === setting.on) {
        return [muted(`${name} ${doing ? 'already does NAT' : 'does no NAT already'}`)];
      }
      if (!setting.on) {
        savePort(device, without(iface.port, 'nat'));
        return [ok(`${name} no longer does NAT: what leaves by it keeps its own address`)];
      }
      savePort(device, { ...iface.port, nat: true });
      if (!isValidIP(iface.ip)) {
        return [
          ok(`${name} now does NAT`),
          muted(`  it has no address yet: nothing is translated until it has one (interface ${ifaceId} ip <address>)`),
        ];
      }
      return [ok(`${name} now does NAT: what leaves by it takes the address ${iface.ip}`)];
    }

    case 'dhcp': {
      if (iface.kind !== 'nic' || isL3Capable(device)) {
        return [
          err(`DHCP gives an address to the network cards of end devices: ${name} gets its own by hand`),
          ...(servesDhcp(device)
            ? [muted(`  to hand out addresses from it: interface ${ifaceId} pool <first> to <last> on ${device.label}`)]
            : []),
        ];
      }
      const using = iface.nic.dhcp === true;
      if (using === setting.on) {
        return using
          ? [muted(`${name} already takes its address from DHCP`), leaseLine(device.id, iface.nic.id)]
          : [muted(`${name} does not take its address from DHCP`)];
      }
      if (!setting.on) {
        saveNic(device, without(iface.nic, 'dhcp'));
        return [
          ok(`${name} no longer takes its address from DHCP: it has no address now`),
          muted(`  give it one: interface ${ifaceId} ip <address>/<prefix> on ${device.label}`),
        ];
      }
      // A card that asks for an address hands out none (and keeps none of
      // its own: the store empties it as it takes it in)
      const served = iface.nic.dhcpServer !== undefined;
      saveNic(device, { ...without(iface.nic, 'dhcpServer'), dhcp: true });
      return [
        ok(`${name} now takes its address from DHCP`),
        leaseLine(device.id, iface.nic.id),
        ...(served ? [muted(`  ${name} no longer hands out addresses itself: a card cannot do both`)] : []),
      ];
    }

    case 'pool':
      return runPool(device, topo, iface, name, setting.pool);
  }
}

/**
 * `interface <n> pool …`: the addresses an interface hands out. A port, a
 * sub-interface of a router or a firewall, or a card of a server.
 */
function runPool(
  device: NetworkDevice,
  topo: Topology,
  iface: DeviceInterface,
  name: string,
  requested: DhcpPool | null
): TerminalLine[] {
  // A router or a firewall serves from its ports, a server from its cards
  const canServe = iface.kind !== 'nic' ? isL3Capable(device) : servesDhcp(device) && !isL3Capable(device);
  if (!canServe) {
    return [
      err(
        `addresses are handed out by a port of a router or a firewall, or by a card of a server: ` +
          `${device.label} is a ${device.type}`
      ),
    ];
  }
  const labelOf = (deviceId: string) => topo.devices.find((d) => d.id === deviceId)?.label ?? deviceId;
  const stateOf = (dhcp: DhcpResolution) =>
    dhcp.pools.find((pool) => pool.deviceId === device.id && pool.interfaceKey === iface.key);
  const current = poolOf(iface);

  if (requested === null) {
    if (!current) return [muted(`${name} hands out no addresses already`)];
    const served = stateOf(resolveDhcp(topo))?.leases ?? [];
    savePool(device, iface, undefined);
    // Who had an address from it, and has none from anybody now
    const after = resolveDhcp(snapshot());
    const left = served
      .filter((lease) => leaseOf(after, lease.deviceId, lease.nicId) === undefined)
      .map((lease) => labelOf(lease.deviceId));
    return [
      ok(`${name} no longer hands out addresses`),
      ...(left.length > 0 ? [muted(`  without an address now: ${left.join(', ')}`)] : []),
    ];
  }

  const gateway = (requested.gateway ?? '').trim();
  const dns = (requested.dns ?? '').trim();
  const pool: DhcpPool = {
    start: requested.start.trim(),
    end: requested.end.trim(),
    ...(gateway ? { gateway } : {}),
    ...(dns ? { dns } : {}),
  };
  const problem = poolProblem(device, iface, pool);
  if (problem) return [err(problem.text)];
  if (
    current &&
    current.start === pool.start &&
    current.end === pool.end &&
    (current.gateway ?? '') === gateway &&
    (current.dns ?? '') === dns
  ) {
    return [muted(`${name} already hands out ${pool.start} to ${pool.end}`)];
  }
  savePool(device, iface, pool);

  const after = resolveDhcp(snapshot());
  const state = stateOf(after);
  const handed = state?.gateway
    ? `gateway ${state.gateway}`
    : 'no gateway: its clients talk inside their network only';
  const lines = [
    ok(
      `${name} now hands out ${pool.start} to ${pool.end}: ${countAddresses(state?.size ?? 0)}, ` +
        `${handed}${dns ? `, DNS server ${dns}` : ''}`
    ),
  ];
  const leases = state?.leases ?? [];
  lines.push(
    leases.length > 0
      ? muted(`  leased now: ${leases.map((lease) => `${labelOf(lease.deviceId)} ${lease.ip}`).join(', ')}`)
      : muted('  no card on its network asks for an address yet: interface <name> dhcp on <device>')
  );
  after.rivals.forEach((group, index) => {
    if (group.some((rival) => rival === state)) lines.push(muted(`  warning: ${after.warnings[index]}`));
  });
  if (!iface.enabled) lines.push(muted(`  ${name} is down: it answers nobody until it is up`));
  return lines;

}

/* ── routes ───────────────────────────────────────────────────────────── */

/** Lowest `prefix-N` id not in use */
function nextId(prefix: string, used: Array<{ id: string }>): string {
  let n = 1;
  while (used.some((entry) => entry.id === `${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}



function runRoute(
  action: 'add' | 'remove',
  destination: string,
  nextHop: string | undefined,
  deviceQuery: string | undefined,
  context: TerminalContext,
  /** `add backup route`: a second route to the network, after the one it has */
  backup = false
): TerminalLine[] {
  const usage =
    action === 'add'
      ? `add ${backup ? 'backup ' : ''}route ${destination} via ${nextHop ?? '<next hop>'} on <device>`
      : `remove route ${destination} from <device>`;
  const found = targetDevice(deviceQuery, context, usage);
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;

  const network = parseNetwork(destination);
  if (!network) {
    return [err(`"${destination}" is not a network: write it as 192.168.30.0/24, or "default"`)];
  }
  const canonical = canonicalNetwork(network);
  const routes = device.routes ?? [];
  const same = (route: StaticRoute) => {
    const parsed = parseNetwork(route.destination);
    return parsed !== undefined && canonicalNetwork(parsed) === canonical;
  };
  const name = formatNetwork(network);

  if (action === 'remove') {
    const toSame = routes.filter(same);
    if (toSame.length === 0) return [muted(`${device.label} has no route to ${name}`)];
    // With a next hop only the route through it goes; without, every route to the network
    const leaving = nextHop === undefined ? toSame : toSame.filter((route) => route.nextHop === nextHop);
    if (leaving.length === 0) return [muted(`${device.label} has no route to ${name} via ${nextHop}`)];
    const remaining = routes.filter((route) => !leaving.includes(route));
    useNetworkStore.getState().updateDevice(device.id, { routes: remaining.length > 0 ? remaining : undefined });
    if (nextHop !== undefined) return [ok(`${device.label}: route to ${name} via ${nextHop} removed`)];
    return [
      ok(
        leaving.length === 1
          ? `${device.label}: route to ${name} removed`
          : `${device.label}: ${leaving.length} routes to ${name} removed`
      ),
    ];
  }

  if (!isL3Capable(device)) {
    return [
      err(`${device.label} is a ${device.type}: routes belong on routers and firewalls`),
      muted(`  an end device has one way out, its gateway: set gateway of ${device.label} to <address>`),
    ];
  }

  // The next hop: an address, or a device with an address on one of this device's networks
  let hop = nextHop ?? '';
  const lines: TerminalLine[] = [];
  if (!isValidIP(hop)) {
    const named = resolveEndpoint(hop, topo)?.device;
    const connected = routingTable(device).filter((entry) => entry.kind === 'connected');
    const shared = named
      ? ownedAddresses(named).find((ip) => isValidIP(ip) && connected.some((entry) => networkContains(entry.network, ip)))
      : undefined;
    if (!named) return [err(`"${hop}" is not an address, nor a device on the canvas`)];
    if (!shared) {
      return [err(`${named.label} has no address on a network of ${device.label}: give the next hop as an address`)];
    }
    lines.push(muted(`  ${named.label} → ${shared}`));
    hop = shared;
  }

  // The first route to a network is the one used; any other is its backup
  const toSame = routes.filter(same);
  const existing = toSame[0];
  const twin = toSame.find((route) => route.nextHop === hop);
  let next: StaticRoute[];
  if (backup) {
    if (twin) return [...lines, muted(`${device.label} already has a route to ${name} via ${hop}`)];
    next = [...routes, { id: nextId('route', routes), destination: canonical, nextHop: hop }];
    if (existing) {
      lines.unshift(
        ok(`${device.label}: backup route to ${name} via ${hop} added`),
        muted(`  used when the interface of the route via ${existing.nextHop} has no working link`)
      );
    } else {
      lines.unshift(
        ok(`${device.label}: route to ${name} via ${hop} added`),
        muted(`  it is the only route to ${name}: there is nothing to back up yet`)
      );
    }
  } else {
    if (existing && existing.nextHop === hop) {
      return [...lines, muted(`${device.label}: route to ${name} via ${hop} is already there, nothing changed`)];
    }
    if (existing && twin && twin !== existing) {
      return [
        err(`${device.label} already has a backup route to ${name} via ${hop}`),
        muted(`  remove it first: remove route ${name} via ${hop} from ${device.label}`),
      ];
    }
    next = existing
      ? routes.map((route) => (route === existing ? { ...route, destination: canonical, nextHop: hop } : route))
      : [...routes, { id: nextId('route', routes), destination: canonical, nextHop: hop }];
    lines.unshift(
      ok(
        existing
          ? `${device.label}: route to ${name} now goes via ${hop} (was ${existing.nextHop})`
          : `${device.label}: route to ${name} via ${hop} added`
      )
    );
  }
  useNetworkStore.getState().updateDevice(device.id, { routes: next });
  if (!hasInterfaceAddresses(device)) {
    lines.push(muted(`  ${device.label} has no interface addresses yet: its routes are not used until a port has one`));
  } else if (!routingTable({ ...device, routes: next }).some((entry) => entry.route?.nextHop === hop && entry.out)) {
    lines.push(muted(`  warning: ${hop} is on none of the networks of ${device.label}: the route cannot be used yet`));
  }
  return lines;
}

/* ── firewall rules ───────────────────────────────────────────────────── */

/**
 * ` (leased by DHCP: …)` when the address a device was named by is one it
 * is leased: what is written with it holds for as long as the lease does
 */
function leasedNote(device: NetworkDevice, address: string): string {
  const leased = (device.nics ?? []).some((nic) => nic.dhcp && nic.ip === address);
  return leased ? ' (leased by DHCP: it changes if the drawing does)' : '';
}

/**
 * One side of a rule as it will be stored: `any`, a zone, an address or a
 * network as typed; a device name becomes its address.
 */
function ruleEndpoint(
  text: string,
  topo: Topology
): { value: string; note?: string } | { error: string } {
  if (isValidRuleEndpoint(text)) {
    const value = text.trim().toLowerCase();
    const network = parseNetwork(value);
    // Networks are stored without host bits; a bare address stays an address
    if (network && value.includes('/')) return { value: canonicalNetwork(network) };
    return { value: value === 'default' ? 'any' : value };
  }
  // (a device on DHCP is named by the address it is leased)
  const named = resolveEndpoint(text, withLeases(topo))?.device;
  const address = named ? primaryAddress(named) : '';
  if (named && isValidIP(address)) {
    return { value: address, note: `${named.label} → ${address}${leasedNote(named, address)}` };
  }
  if (named) return { error: `${named.label} has no address to write in a rule` };
  return {
    error: `"${text}" is not any, a zone (trust, untrust, dmz), an address, a network or a device`,
  };
}

function runRuleAdd(
  command: Extract<Command, { kind: 'rule-add' }>,
  context: TerminalContext
): TerminalLine[] {
  const found = targetDevice(
    command.device,
    context,
    `add rule ${command.action} ${command.service} from ${command.source} to ${command.destination} on <device>`
  );
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;
  if (!isL3Capable(device)) {
    return [err(`${device.label} is a ${device.type}: rules belong on routers and firewalls`)];
  }

  const source = ruleEndpoint(command.source, topo);
  if ('error' in source) return [err(source.error)];
  const destination = ruleEndpoint(command.destination, topo);
  if ('error' in destination) return [err(destination.error)];

  const rules = device.firewallRules ?? [];
  const position = command.position ?? rules.length + 1;
  if (position > rules.length + 1) {
    return [
      err(
        rules.length === 0
          ? `${device.label} has no rules yet: the first one goes at position 1`
          : `${device.label} has ${rules.length} rule${rules.length === 1 ? '' : 's'}: the position must be 1-${rules.length + 1}`
      ),
    ];
  }

  const rule: FirewallRule = {
    id: nextId('rule', rules),
    action: command.action,
    service: command.service,
    source: source.value,
    destination: destination.value,
  };
  const next = [...rules.slice(0, position - 1), rule, ...rules.slice(position - 1)];
  useNetworkStore.getState().updateDevice(device.id, { firewallRules: next });

  const lines = [ok(`${device.label}: rule ${position} added — ${describeRule(rule)}`)];
  for (const side of [source, destination]) {
    if (side.note) lines.push(muted(`  ${side.note}`));
  }
  // A rule that names a zone no port is in can never match
  const zones = new Set((device.ports ?? []).map((p) => p.securityZone).filter(Boolean));
  const zoned = device.type.toLowerCase().includes('firewall');
  for (const value of [rule.source, rule.destination]) {
    if ((value === 'trust' || value === 'untrust' || value === 'dmz') && !zones.has(value)) {
      lines.push(
        muted(
          zoned
            ? `  no port of ${device.label} is in zone ${value} yet: interface <n> zone ${value} on ${device.label}`
            : `  zones belong to the ports of a firewall: on ${device.label} a rule that names ${value} never matches`
        )
      );
    }
  }
  // A router's first rule brings the implicit deny of its access list with
  // it; so does a firewall's, on the links whose zone it cannot tell
  if (!zoned && !deniesTheRest(rules)) {
    lines.push(muted(`  from now on ${device.label} blocks what no rule allows`));
  }
  const gaps = zoned && !deniesTheRest(rules) ? zoneGaps(topo, device) : [];
  if (gaps.length > 0) {
    lines.push(
      muted(`  from now on ${device.label} blocks what no rule allows where it cannot tell the zone of both sides:`),
      ...gaps.map((gap) => muted(`    ${gap}`))
    );
  }
  return lines;
}

function runRuleRemove(position: number, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `remove rule ${position} from <device>`);
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;
  const rules = device.firewallRules ?? [];
  const rule = rules[position - 1];
  if (!rule) {
    return [
      err(
        rules.length === 0
          ? `${device.label} has no rules`
          : `${device.label} has no rule ${position} (it has ${rules.length})`
      ),
    ];
  }
  const remaining = rules.filter((entry) => entry !== rule);
  useNetworkStore.getState().updateDevice(device.id, {
    firewallRules: remaining.length > 0 ? remaining : undefined,
  });
  const lines = [ok(`${device.label}: rule ${position} removed — ${describeRule(rule)}`)];
  // (a router left with no rule switched on filters nothing any more; a
  // firewall lets through again what crosses a link whose zone it cannot tell)
  const isFirewall = device.type.toLowerCase().includes('firewall');
  const isRouter = isL3Capable(device) && !isFirewall;
  const left = remaining.length === 0 ? 'has no rules left' : 'has no rule switched on left';
  if (deniesTheRest(rules) && !deniesTheRest(remaining)) {
    if (isRouter) lines.push(muted(`  ${device.label} ${left}: it lets everything through`));
    else if (isFirewall && zoneGaps(topo, device).length > 0) {
      lines.push(
        muted(`  ${device.label} ${left}: where it cannot tell the zone of both sides it lets the packet through`)
      );
    }
  }
  return lines;
}

/* ── port forwards ────────────────────────────────────────────────────── */

function runForwardAdd(
  command: Extract<Command, { kind: 'forward-add' }>,
  context: TerminalContext
): TerminalLine[] {
  const found = targetDevice(
    command.device,
    context,
    `add forward ${command.service} from interface ${command.iface} to ${command.to} on <device>`
  );
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;
  if (!isL3Capable(device)) {
    return [err(`${device.label} is a ${device.type}: forwards belong on routers and firewalls`)];
  }
  // `1.10` publishes the address of the sub-interface of VLAN 10 on port 1
  const sub = subInterfaceId(command.iface);
  const iface = sub ? undefined : findInterface(device, command.iface);
  if (sub) {
    // (one that cannot be made is not suggested: why not is said instead)
    const refused = subinterfaceRefusal(device, sub);
    if (refused) return refused;
    if (!subInterfaceAt(device, sub.portId, sub.vlan)) {
      return [err(`${device.label} has no interface ${command.iface}`), muted(`  make it first: add interface ${command.iface} on ${device.label}`)];
    }
  } else if (!iface || iface.kind !== 'port') {
    return [err(`${device.label} has no interface "${command.iface}" (it has: ${interfaceNames(device)})`)];
  }

  // The address inside, as typed; a device name becomes its address
  let to = command.to.trim();
  let note: string | undefined;
  if (!isValidIP(to)) {
    // (a device on DHCP is named by the address it is leased)
    const named = resolveEndpoint(to, withLeases(topo))?.device;
    const address = named ? primaryAddress(named) : '';
    if (!named) return [err(`"${command.to}" is not an address or a device`)];
    if (!isValidIP(address)) return [err(`${named.label} has no address to forward to`)];
    note = `${named.label} → ${address}${leasedNote(named, address)}`;
    to = address;
  }

  const forwards = device.portForwards ?? [];
  const forward: PortForward = {
    id: nextId('forward', forwards),
    service: command.service,
    port: sub ? sub.portId : (iface as Extract<typeof iface, { kind: 'port' }>).port.id,
    ...(sub ? { vlan: sub.vlan } : {}),
    to,
  };
  const problem = forwardProblem(device, forward);
  if (problem) return [err(problem)];
  const same = forwards.findIndex(
    (entry) =>
      entry.service === forward.service &&
      entry.port === forward.port &&
      entry.vlan === forward.vlan &&
      entry.to === forward.to
  );
  if (same !== -1) return [muted(`${device.label} already has it: forward ${same + 1}`)];

  useNetworkStore.getState().updateDevice(device.id, { portForwards: [...forwards, forward] });

  const lines = [ok(`${device.label}: forward ${forwards.length + 1} added — ${describeForward(forward)}`)];
  if (note) lines.push(muted(`  ${note}`));
  lines.push(muted(`  from outside it is reached at ${forwardAddress(device, forward)}`));
  // An earlier forward for the same service on the same port takes the traffic first
  const before = forwards.findIndex(
    (entry) =>
      entry.enabled !== false &&
      entry.port === forward.port &&
      entry.vlan === forward.vlan &&
      (entry.service === 'any' || forward.service === 'any' || entry.service === forward.service)
  );
  if (before !== -1) {
    lines.push(muted(`  warning: forward ${before + 1} comes first for the same interface and service`));
  }
  // A firewall filters what a forward lets in
  const filters = device.type.toLowerCase().includes('firewall');
  const allowed = (device.firewallRules ?? []).some(
    (rule) => rule.enabled !== false && rule.action === 'allow' && rule.destination === to
  );
  if (filters && !allowed) {
    lines.push(
      muted(
        `  a firewall also needs a rule that lets it in: ` +
          `add rule allow ${forward.service} from untrust to ${to} on ${device.label}`
      )
    );
  }
  return lines;
}

function runForwardRemove(
  position: number,
  deviceQuery: string | undefined,
  context: TerminalContext
): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, `remove forward ${position} from <device>`);
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  const forwards = device.portForwards ?? [];
  const forward = forwards[position - 1];
  if (!forward) {
    return [
      err(
        forwards.length === 0
          ? `${device.label} has no forwards`
          : `${device.label} has no forward ${position} (it has ${forwards.length})`
      ),
    ];
  }
  const remaining = forwards.filter((entry) => entry !== forward);
  useNetworkStore.getState().updateDevice(device.id, {
    portForwards: remaining.length > 0 ? remaining : undefined,
  });
  return [ok(`${device.label}: forward ${position} removed — ${describeForward(forward)}`)];
}

/* ── DNS records ──────────────────────────────────────────────────────── */

/** The server a record command acts on, or the lines saying why not */
function recordServer(
  deviceQuery: string | undefined,
  context: TerminalContext,
  usage: string
): { device: NetworkDevice; topo: Topology } | { errorLines: TerminalLine[] } {
  const found = targetDevice(deviceQuery, context, usage);
  if ('errorLines' in found) return found;
  if (!servesDns(found.device)) {
    return {
      errorLines: [err(`${found.device.label} is a ${found.device.type}: records are kept by servers`)],
    };
  }
  return found;
}

function runRecordAdd(
  command: Extract<Command, { kind: 'record-add' }>,
  context: TerminalContext
): TerminalLine[] {
  const found = recordServer(command.device, context, `add record ${command.name} ${command.address} on <server>`);
  if ('errorLines' in found) return found.errorLines;
  const { device, topo } = found;
  if (!isHostName(command.name)) return [err(notAHostName(command.name))];
  const name = hostNameKey(command.name);

  // The address, as typed; a device name becomes its address
  let address = command.address.trim();
  let note: string | undefined;
  if (!isValidIP(address)) {
    // (a device on DHCP is named by the address it is leased)
    const named = resolveEndpoint(address, withLeases(topo))?.device;
    const own = named ? primaryAddress(named) : '';
    if (!named) return [err(`"${command.address}" is not an address or a device`)];
    if (!isValidIP(own)) return [err(`${named.label} has no address for a name to stand for`)];
    note = `${named.label} → ${own}${leasedNote(named, own)}`;
    address = own;
  }

  const records = device.dnsRecords ?? [];
  const at = records.findIndex((record) => hostNameKey(record.name) === name);
  const existing = records[at];
  if (existing && existing.address === address) {
    return [muted(`${device.label} already has it: record ${at + 1}`)];
  }
  // One name, one address: a name that is there takes the new address
  const next: DnsRecord[] = existing
    ? records.map((record) => (record === existing ? { ...record, name, address } : record))
    : [...records, { id: nextId('record', records), name, address }];
  useNetworkStore.getState().updateDevice(device.id, { dnsRecords: next });

  const lines = [
    ok(
      existing
        ? `${device.label}: record ${at + 1} — ${name} is now ${address} (was ${existing.address})`
        : `${device.label}: record ${next.length} added — ${name} is ${address}`
    ),
  ];
  if (note) lines.push(muted(`  ${note}`));
  return lines;
}

function runRecordRemove(
  which: string,
  deviceQuery: string | undefined,
  context: TerminalContext
): TerminalLine[] {
  const found = recordServer(deviceQuery, context, `remove record ${which} from <server>`);
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  const records = device.dnsRecords ?? [];
  if (records.length === 0) return [err(`${device.label} has no records`)];

  // By its place in the list, or by its name
  const byNumber = /^\d+$/.test(which);
  const at = byNumber
    ? parseInt(which, 10) - 1
    : records.findIndex((record) => hostNameKey(record.name) === hostNameKey(which));
  const record = records[at];
  if (!record) {
    return [
      err(
        byNumber
          ? `${device.label} has no record ${which} (it has ${records.length})`
          : `${device.label} has no record for ${hostNameKey(which)}`
      ),
    ];
  }
  const remaining = records.filter((entry) => entry !== record);
  useNetworkStore.getState().updateDevice(device.id, {
    dnsRecords: remaining.length > 0 ? remaining : undefined,
  });
  return [ok(`${device.label}: record ${at + 1} removed — ${record.name} is ${record.address}`)];
}

/* ── spanning tree ────────────────────────────────────────────────────── */

/** `priority 4096, MAC 02:00:00:00:00:01` (no MAC: the drawing gives the switch none) */
function identityText(priority: number, mac: string | undefined): string {
  return `priority ${priority}${mac ? `, MAC ${mac}` : ''}`;
}

/** The priority a switch has: the one saved, else the default */
function bridgePriorityOf(d: NetworkDevice): number {
  return d.stp?.priority ?? BRIDGE_PRIORITY_DEFAULT;
}

/** What is at the other end of the cable of a port: `SW-Floor-2 (port 7)`, `PC-1 (eth0)` */
function towardsText(topo: Topology, port: StpPort): string {
  const far = port.end === 'source' ? 'target' : 'source';
  const peer = topo.devices.find((d) => d.id === port.connection[far]);
  const iface = peer ? boundInterface(port.connection, peer, far) : undefined;
  return `${peer?.label ?? '?'}${iface ? ` (${iface.label})` : ''}`;
}

/** The interface of a port of the tree on its own switch: `port 7`, `eth0`, or `-` for an end attached to none */
function portText(device: NetworkDevice, port: StpPort): string {
  return boundInterface(port.connection, device, port.end)?.label ?? '-';
}

/** A row of a table: its cells, and how it is said */
interface TableRow {
  cells: string[];
  tone?: TerminalLine['tone'];
}

/**
 * A table whose columns are as wide as what is in them: the window of the
 * terminal is narrow, and a row that does not fit goes on in the next line.
 */
function tableLines(headings: string[], rows: TableRow[], indent = ''): TerminalLine[] {
  const widths = headings.map((title, at) => Math.max(title.length, ...rows.map((row) => row.cells[at].length)));
  const text = (cells: string[]) => (indent + cells.map((cell, at) => cell.padEnd(widths[at])).join('  ')).trimEnd();
  return [heading(text(headings)), ...rows.map((row) => line(text(row.cells), row.tone ?? 'normal'))];
}

const STP_PORT_HEADINGS = ['PORT', 'TOWARDS', 'ROLE', 'STATE'];

/** The rows of the ports of one switch; those a failure opened say so */
function stpPortRows(
  topo: Topology,
  device: NetworkDevice,
  ports: StpPort[],
  opened: Map<string, CableEnd> | undefined
): Array<TableRow & { port: StpPort; opened: boolean }> {
  // (by port number, then the ends attached to none, in the order of the cables)
  const numberOf = (port: StpPort) => {
    const iface = boundInterface(port.connection, device, port.end);
    return iface?.kind === 'port' ? iface.port.id : Infinity;
  };
  const ordered = [...ports].sort((a, b) => (numberOf(a) === numberOf(b) ? 0 : numberOf(a) < numberOf(b) ? -1 : 1));
  return ordered.map((port) => ({
    cells: [portText(device, port), towardsText(topo, port), port.role, port.state],
    tone: port.state === 'blocked' ? 'muted' : 'normal',
    port,
    opened: opened?.get(port.connection.id) === port.end,
  }));
}

/** `port 7 on SW-Floor-2 was blocked, and the failures opened it` */
function openedLine(device: NetworkDevice, port: StpPort): TerminalLine {
  return muted(`  ${portText(device, port)} on ${device.label} was blocked, and the failures opened it`);
}

/** `SW-Core is the root` / `SW-A and SW-B are the roots`, of the parts of the drawing that are joined */
function rootsText(tree: SpanningTree): string {
  const roots = rootNames(tree);
  if (roots.length === 0) return 'no switch takes part';
  return roots.length === 1 ? `${roots[0]} is the root` : `${roots.join(' and ')} are the roots`;
}

/** The roots of the tree, one for each part of the drawing that is joined */
function rootNames(tree: SpanningTree): string[] {
  return [...new Set([...tree.switches.values()].map((entry) => entry.root.label))];
}

/** `1 port is blocked` / `no port is blocked` */
function blockedText(tree: SpanningTree): string {
  let count = 0;
  for (const ends of tree.blocked.values()) count += ends.size;
  return count === 0 ? 'no port is blocked' : `${count} port${count === 1 ? ' is' : 's are'} blocked`;
}

/** The storms, one line each; with `only`, those that reach that switch, on the loop or beyond it */
function stormLines(tree: SpanningTree, only?: NetworkDevice): TerminalLine[] {
  const reaching = only && new Set([...(tree.stormed.get(only.id)?.values() ?? [])].map((hit) => hit.storm));
  return tree.storms
    .filter((storm) => only === undefined || storm.devices.some((d) => d.id === only.id) || reaching?.has(storm))
    .map((storm) => err(`  ${stormReason(storm)}`));
}

/** `show spanning-tree [of] [<switch>]` */
function showSpanningTree(topo: Topology, device?: NetworkDevice): TerminalLine[] {
  if (device && !isSwitchLike(device)) {
    return [
      muted(
        `${device.label} is a ${device.type}, not a switch: spanning tree runs on switches only, ` +
          `and a ${device.type} takes no part in it`
      ),
    ];
  }
  const switches = topo.devices.filter(isSwitchLike);
  if (switches.length === 0) return [muted('no switch on the drawing: spanning tree runs on switches')];

  const tree = spanningTree(topo);
  const opened = openedEnds(topo);
  const failing = hasFailures(topo.failures);
  const title = `SPANNING TREE — one tree for all the VLANs${failing ? ', the drawing as it is now with its failures' : ''}`;

  if (device) {
    const entry = tree.switches.get(device.id);
    const lines = [heading(`${device.label} — ${identityText(bridgePriorityOf(device), device.mac)}`)];
    if (isDeviceDown(topo, device.id)) {
      return [...lines, muted(`  ${device.label} is down: it takes no part in the tree`)];
    }
    if (device.stp?.enabled === false) {
      lines.push(muted(`  spanning tree is off on ${device.label}: it takes no part in the tree, and none of its ports is blocked`));
      return [...lines, ...stormLines(tree, device)];
    }
    if (!entry) {
      return [...lines, muted(`  ${device.label} routes: it carries no spanning-tree messages, and takes no part in the tree`)];
    }
    const way = entry.rootPort
      ? `root ${entry.root.label}, cost ${entry.rootCost} through ${portText(device, entry.rootPort)}`
      : `${device.label} is the root`;
    lines.push(line(`  ${way}`));
    if (entry.ports.length === 0) lines.push(muted('  no cable that is up'));
    else {
      const rows = stpPortRows(topo, device, entry.ports, opened);
      const withCost = rows.map((row) => ({ ...row, cells: [...row.cells, String(row.port.cost)] }));
      lines.push(...tableLines([...STP_PORT_HEADINGS, 'COST'], withCost, '  '));
      for (const row of rows) if (row.opened) lines.push(openedLine(device, row.port));
    }
    return [...lines, ...stormLines(tree, device)];
  }

  const lines = [heading(title), line(`  ${rootsText(tree)}; ${blockedText(tree)}`)];
  const parts = new Map<string, NetworkDevice[]>();
  for (const entry of tree.switches.values()) {
    parts.set(entry.root.id, [...(parts.get(entry.root.id) ?? []), entry.device]);
  }
  for (const entry of tree.switches.values()) {
    if (entry.root.id !== entry.device.id) continue;
    const size = parts.get(entry.device.id)?.length ?? 1;
    lines.push(line(`  root ${entry.device.label}: ${identityText(entry.priority, entry.mac)}, ${size} switch${size === 1 ? '' : 'es'}`));
  }

  if (tree.switches.size > 0) {
    lines.push(
      ...tableLines(
        ['SWITCH', 'PRIORITY', 'MAC', 'ROOT COST', 'ROOT PORT'],
        [...tree.switches.values()].map((entry) => ({
          cells: [
            entry.device.label,
            String(entry.priority),
            entry.mac ?? '-',
            String(entry.rootCost),
            entry.rootPort ? portText(entry.device, entry.rootPort) : '-',
          ],
        }))
      )
    );
    const rows: TableRow[] = [];
    const notes: TerminalLine[] = [];
    for (const entry of tree.switches.values()) {
      if (entry.ports.length === 0) {
        rows.push({ cells: [entry.device.label, '-', 'no cable that is up', '-', '-'], tone: 'muted' });
        continue;
      }
      stpPortRows(topo, entry.device, entry.ports, opened).forEach((row, index) => {
        rows.push({ cells: [index === 0 ? entry.device.label : '', ...row.cells], tone: row.tone });
        if (row.opened) notes.push(openedLine(entry.device, row.port));
      });
    }
    lines.push(...tableLines(['SWITCH', ...STP_PORT_HEADINGS], rows), ...notes);
  }

  const off = switches.filter((d) => d.stp?.enabled === false && !isDeviceDown(topo, d.id));
  if (off.length > 0) {
    lines.push(
      muted(`  spanning tree is off on ${off.map((d) => d.label).join(', ')}: none of ${off.length === 1 ? 'its' : 'their'} ports is blocked`)
    );
  }
  const down = switches.filter((d) => isDeviceDown(topo, d.id));
  if (down.length > 0) lines.push(muted(`  down: ${down.map((d) => d.label).join(', ')}`));
  if (switches.some((d) => d.stp?.mode === 'PVST+' || d.stp?.mode === 'MST')) {
    lines.push(muted('  the mode is kept on the switch, but the tree is one for all the VLANs whatever it is'));
  }
  lines.push(...stormLines(tree));
  return lines;
}

/** The two bridge priorities nearest to a number that is none: `4096 and 8192` */
function nearestPriorities(value: number): [number, number] {
  const high = Math.min(BRIDGE_PRIORITY_MAX, Math.ceil(value / BRIDGE_PRIORITY_STEP) * BRIDGE_PRIORITY_STEP);
  const low = high > value ? high - BRIDGE_PRIORITY_STEP : high;
  return low === high ? [high - BRIDGE_PRIORITY_STEP, high] : [low, high];
}

/** What the tree is now, after a setting: the root, the blocked ports, and a storm if there is one */
function treeAfter(topo: Topology, before: SpanningTree): TerminalLine[] {
  const tree = spanningTree(topo);
  const was = rootNames(before);
  const changed = was.join() !== rootNames(tree).join();
  const lines = [muted(`  now: ${rootsText(tree)}${changed ? ` (was ${was.join(' and ') || 'nobody'})` : ''}; ${blockedText(tree)}`)];
  for (const storm of tree.storms) lines.push(muted(`  warning: ${stormReason(storm)}`));
  return lines;
}

/** `spanning-tree on|off|priority <n> on <switch>` */
function runStp(setting: StpSetting, deviceQuery: string | undefined, context: TerminalContext): TerminalLine[] {
  const found = targetDevice(deviceQuery, context, 'spanning-tree on|off|priority <n> on <switch>');
  if ('errorLines' in found) return found.errorLines;
  const { device } = found;
  if (!isSwitchLike(device)) {
    return [err(`${device.label} is a ${device.type}, not a switch: spanning tree runs on switches only`)];
  }
  const current = device.stp;
  const on = current?.enabled !== false;
  const before = spanningTree(view());

  if (setting.what === 'priority') {
    const { value } = setting;
    if (value > BRIDGE_PRIORITY_MAX || value % BRIDGE_PRIORITY_STEP !== 0) {
      const [low, high] = nearestPriorities(value);
      return [
        err(`${value} is not a bridge priority: it is a multiple of ${BRIDGE_PRIORITY_STEP}, from 0 to ${BRIDGE_PRIORITY_MAX}`),
        muted(`  the nearest are ${low} and ${high}`),
      ];
    }
    if (bridgePriorityOf(device) === value) {
      return [muted(`${device.label}: the bridge priority is ${value} already`)];
    }
    // (as the window of the device keeps it: a setting saved, on, with its mode)
    useNetworkStore.getState().updateDevice(device.id, {
      stp: { enabled: on, mode: current?.mode ?? 'RSTP', priority: value },
    });
    const lines = [ok(`${device.label}: bridge priority is now ${value}`)];
    if (!on) {
      lines.push(muted(`  spanning tree is off on ${device.label}: the priority counts when it is turned on`));
      return lines;
    }
    return [...lines, ...treeAfter(view(), before)];
  }

  if (on === setting.on) return [muted(`${device.label}: spanning tree is ${on ? 'on' : 'off'} already`)];
  useNetworkStore.getState().updateDevice(device.id, {
    stp: { enabled: setting.on, mode: current?.mode ?? 'RSTP', priority: bridgePriorityOf(device) },
  });
  return [ok(`${device.label}: spanning tree is now ${setting.on ? 'on' : 'off'}`), ...treeAfter(view(), before)];
}

/* ── simulated failures ──────────────────────────────────────────────── */

/**
 * Failures are simulated in presentation mode, and only there: outside it the
 * commands do not act and say where to go. The names of the button and of the
 * menu entry are read from the English dictionary, the terminal's language.
 */
function presentationOnly(): TerminalLine[] | undefined {
  if (usePresentationStore.getState().active) return undefined;
  const { menu } = dictionaryOf('en');
  return [
    err(
      `failures are simulated in presentation mode: press "${menu.present}" in the menu bar, ` +
        `or choose ${menu.view.title} → "${menu.view.presentation}"`
    ),
  ];
}

/** How a cable between two devices is named, as the engine says it: `link R-HQ–R-Branch` */
const cableName = (a: NetworkDevice, b: NetworkDevice) => `link ${a.label}–${b.label}`;

/**
 * The cable `fail link` / `repair link` means: the only one between the two
 * devices, or the one `by` names (an interface of `a`). With several and no
 * way to tell, the answer lists how to name each.
 */
function findCable(
  verb: 'fail' | 'repair',
  a: NetworkDevice,
  b: NetworkDevice,
  by: string | undefined,
  topo: Topology
): { connection: NetworkConnection } | { errorLines: TerminalLine[] } {
  let cables = topo.connections.filter(
    (c) => (c.source === a.id && c.target === b.id) || (c.source === b.id && c.target === a.id)
  );
  if (cables.length === 0) return { errorLines: [muted(`${a.label} and ${b.label} are not connected`)] };

  if (by !== undefined) {
    const iface = findInterface(a, by);
    if (!iface) {
      return { errorLines: [err(`${a.label} has no interface "${by}" (it has ${interfaceNames(a)})`)] };
    }
    cables = cables.filter((c) => boundInterface(c, a)?.key === iface.key);
    if (cables.length === 0) {
      return { errorLines: [muted(`no link between ${a.label} and ${b.label} on ${interfacePhrase(iface)}`)] };
    }
  }
  if (cables.length === 1) return { connection: cables[0] };

  const lines = [
    err(`${cables.length} links join ${a.label} and ${b.label}: say which one by an interface of ${a.label}`),
  ];
  for (const cable of cables) {
    const here = boundInterface(cable, a);
    const there = boundInterface(cable, b);
    if (here) {
      lines.push(
        muted(`  ${verb} link ${a.label} to ${b.label} by ${here.label}   [${here.label} ↔ ${there?.label ?? '?'}]`)
      );
    } else {
      lines.push(muted(`  a link that is on no interface of ${a.label}: it cannot be named`));
    }
  }
  return { errorLines: lines };
}

function runFailure(
  verb: 'fail' | 'repair',
  target: FailureTarget | { what: 'all' },
  context: TerminalContext
): TerminalLine[] {
  const refused = presentationOnly();
  if (refused) return refused;
  const presentation = usePresentationStore.getState();

  if (target.what === 'all') {
    if (presentation.failedDevices.length === 0 && presentation.failedConnections.length === 0) {
      return [muted('nothing is down')];
    }
    presentation.repairAll();
    return [ok('everything is working again')];
  }

  if (target.what === 'device') {
    const found = targetDevice(target.device, context, `${verb} <device>`);
    if ('errorLines' in found) return found.errorLines;
    const { device } = found;
    const isDown = presentation.failedDevices.includes(device.id);
    if (verb === 'fail') {
      if (isDown) return [muted(`${device.label} is already down`)];
      presentation.toggleDeviceFailure(device.id);
      return [line(`${device.label} is down`)];
    }
    if (!isDown) return [muted(`${device.label} is not down`)];
    presentation.toggleDeviceFailure(device.id);
    return [ok(`${device.label} is working again`)];
  }

  const topo = snapshot();
  const resA = resolveOrError(target.a, topo);
  if ('errorLines' in resA) return resA.errorLines;
  const resB = resolveOrError(target.b, topo);
  if ('errorLines' in resB) return resB.errorLines;
  const [a, b] = [resA.device, resB.device];
  if (a.id === b.id) return [err('a link joins two different devices')];
  const found = findCable(verb, a, b, target.by, topo);
  if ('errorLines' in found) return found.errorLines;

  const name = cableName(a, b);
  const isCut = presentation.failedConnections.includes(found.connection.id);
  if (verb === 'fail') {
    if (isCut) return [muted(`${name} is already down`)];
    presentation.toggleConnectionFailure(found.connection.id);
    return [line(`${name} is down`)];
  }
  if (!isCut) return [muted(`${name} is not down`)];
  presentation.toggleConnectionFailure(found.connection.id);
  return [ok(`${name} is working again`)];
}

/** `show failures`: what is down, and what that does to the rest of the network, in the words of the presentation panel */
function showFailures(): TerminalLine[] {
  const refused = presentationOnly();
  if (refused) return refused;
  const { failedDevices, failedConnections, flow } = usePresentationStore.getState();
  const { devices, connections, globalNetworkSettings } = useNetworkStore.getState();
  const byId = new Map(devices.map((d) => [d.id, d]));
  const down = failedDevices.flatMap((id) => (byId.has(id) ? [`${byId.get(id)!.label} is down`] : []));
  const cut = connections
    .filter((c) => failedConnections.includes(c.id) && byId.has(c.source) && byId.has(c.target))
    .map((c) => `${cableName(byId.get(c.source)!, byId.get(c.target)!)} is down`);
  if (down.length + cut.length === 0) return [muted('nothing is down')];

  const lines = [
    heading(`FAILURES (${down.length + cut.length})`),
    ...[...down, ...cut].map((text) => line(`  ${text}`)),
  ];

  // The same count the panel makes: every exchange between two end devices, with and without the failures
  const words = dictionaryOf('en');
  const impact = words.presentation.impact;
  const name = words.common.services[flow];
  const report = impactOf(
    { devices, connections },
    { devices: failedDevices, connections: failedConnections },
    { flow, emailMode: globalNetworkSettings.emailMode ?? 'auto' }
  );
  lines.push(heading(impact.heading));
  if (report.endpoints.length < 2) {
    lines.push(muted(`  ${impact.tooFewEndDevices}`));
  } else if (report.working === 0) {
    lines.push(muted(`  ${impact.nothingWorked(name)}`));
  } else {
    lines.push(line(`  ${impact.scope(name, report.endpoints.length, report.working)}`));
    lines.push(
      report.broken.length > 0 ? err(`  ${impact.stop(report.broken.length)}`) : ok(`  ${impact.stop(0)}`)
    );
    if (report.rerouted.length > 0) lines.push(line(`  ${impact.takeAnotherWay(report.rerouted.length)}`));
    if (report.unchanged > 0) lines.push(line(`  ${impact.doNotChange(report.unchanged)}`));
  }
  return lines;
}

/* ── help ─────────────────────────────────────────────────────────────── */

/**
 * The command reference: what `help` prints, and the list the in-app guide
 * shows. One table, so the two can never disagree.
 */
export const COMMAND_REFERENCE: Array<[string, string]> = [
  ['ping <target> [from <device>]', 'does it answer? request and reply'],
  ['trace <target> [from <device>] [as web|email|dns]', 'one way, hop by hop, with what each device did'],
  ['traceroute <target> [from <device>]', 'the routers on the way, with the time to each (also tracert)'],
  ['browse | mail | download <target> [from <device>]', 'a whole web, email or download exchange'],
  ['resolve <name> [from <device>]', 'ask the DNS server of a device what address a name stands for'],
  ['show devices | vlans | connections', 'topology overview'],
  ['show interfaces [of] <device>', 'unified ports + NICs table (the standard view)'],
  ['show ip [of] <device>', 'compact addressing summary (also ipconfig/ifconfig)'],
  ['show routes | rules | nat [of] <device>', 'routing table, rules, address translation'],
  ['show dhcp [[of] <device>]', 'DHCP: who hands out addresses, who got which, who got none'],
  ['show dns [[of] <device>]', 'DNS: the names a server answers for, the server each card asks'],
  ['show config | ports | neighbors <device>', 'device detail'],
  ['show spanning-tree [[of] <switch>]', 'which port of which switch is blocked, and why (also show stp)'],
  ['set ip|gateway|subnet|name of <device> to <value>', 'change device config'],
  ['spanning-tree on|off|priority <n> on <switch>', 'a switch takes part in the tree or not; its bridge priority (also stp …)'],
  ['interface <n> up|down on <device>', 'interface state (also enable|disable port <n>)'],
  ['interface <n> ip <address>/<prefix> on <device>', 'address of a router/firewall port or network card'],
  ['interface <n> access <vlan> | trunk <vlans>|all | default', 'VLAN of a switch port'],
  ['interface <n> native <vlan>|none on <switch>', 'the VLAN a trunk carries untagged (native VLAN, 1 unless set)'],
  ['interface <n>.<vlan> ip <address>/<prefix> on <router>', 'a sub-interface: one VLAN on a router port (router on a stick)'],
  ['add|remove interface <n>.<vlan> on|from <router>', 'make or take away a sub-interface (up|down, zone, nat, pool too)'],
  ['interface <n> zone trust|untrust|dmz|none on <device>', 'security zone of a firewall port'],
  ['interface <n> nat [off] on <device>', 'source NAT on a router/firewall port: what leaves takes its address'],
  ['interface <name> dhcp [off] on <device>', 'a network card takes its address from a DHCP server'],
  ['interface <n> [dhcp] pool <first> to <last> on <device>', 'DHCP server on a router/firewall port or a server card (pool none)'],
  ['interface <name> dns <address>|none on <device>', 'the DNS server a network card asks when a name is used'],
  ['add route <network>|default via <next hop> on <device>', 'static route (remove route <network> from <device>)'],
  ['add backup route <network> via <next hop> on <device>', 'second route to a network, used when the line of the first is down'],
  ['add rule allow|deny <service> from <src> to <dst> on <fw>', 'rule of a router or firewall (remove rule <n> from <fw>)'],
  ['add forward <svc> from interface <n> to <address> on <dev>', 'publish a service inside (remove forward <n> from <dev>); <n> may be <port>.<vlan>'],
  ['add record <name> <address> on <server>', 'a name a DNS server answers for (remove record <n>|<name> from <server>)'],
  ['add vlan <id> to <device>', 'VLAN list of a device (remove vlan <id> from <device>)'],
  ['connect <A> to <B>', 'create a link (disconnect <A> from <B>)'],
  ['link <A> to <B> medium|length|delay <value>', 'the cable of a link: what it is, how long, its delay (one way)'],
  ['fail <device> | fail link <A> to <B> [by <interface>]', 'simulate a failure, in presentation mode'],
  ['repair <device> | repair link <A> to <B> | repair all', 'put it back'],
  ['show failures', 'what is down, and what that stops on the rest of the network'],
  ['use <device> / exit', 'enter/leave device context (implies "from" and "on")'],
  ['clear, help [command]', 'screen and this reference'],
];

/** Width of the syntax column */
const SYNTAX_WIDTH = 58;

/** Where the reference of the language is explained, command by command: the last line of `help` */
export const REFERENCE_URL = 'https://app.pixelcake.dev/docs/terminal/';

/** Words that stand for the word a line of the reference is written with */
const HELP_ALIASES: Record<string, string> = { stp: 'spanning-tree', 'spanning tree': 'spanning-tree' };

function runHelp(topic?: string): TerminalLine[] {
  if (topic) {
    const wanted = HELP_ALIASES[topic.toLowerCase()] ?? topic.toLowerCase();
    const match = COMMAND_REFERENCE.filter(([syntax]) => syntax.toLowerCase().includes(wanted));
    if (match.length > 0) {
      return match.map(([syntax, desc]) => line(`${syntax.padEnd(SYNTAX_WIDTH)} ${desc}`));
    }
    return [err(`no help for "${topic}" — try "help" for the full list`)];
  }
  return [
    heading(`PixelCake terminal — NCL v${NCL_VERSION} (Network Command Language, vendor-neutral)`),
    ...COMMAND_REFERENCE.map(([syntax, desc]) => line(`  ${syntax.padEnd(SYNTAX_WIDTH)} ${desc}`)),
    muted('  device names are case-insensitive and may be multi-word; IPs work anywhere a device is expected'),
    muted('  a host name (www.company.example) works as a target: the source asks its DNS server for the address first'),
    muted(`  every command explained, with examples: ${REFERENCE_URL}`),
  ];
}

/* ── entry point ──────────────────────────────────────────────────────── */

export function executeCommand(rawInput: string, context: TerminalContext): ExecutionResult {
  const command: Command = parse(rawInput);

  switch (command.kind) {
    case 'empty':
      return { lines: [], context };
    case 'clear':
      return { lines: [], context, clear: true };
    case 'help':
      return { lines: runHelp(command.topic), context };
    case 'exit':
      if (!context.deviceLabel) return { lines: [muted('already at global scope')], context };
      return { lines: [muted(`left ${context.deviceLabel}`)], context: { deviceLabel: null } };
    case 'use': {
      const topo = snapshot();
      const res = resolveOrError(command.device, topo);
      if ('errorLines' in res) return { lines: res.errorLines, context };
      return {
        lines: [ok(`context: ${res.device.label} — "from" is now implied, "exit" to leave`)],
        context: { deviceLabel: res.device.label },
      };
    }
    case 'ping':
      return { ...runDiagnostic('ping', command.target, command.from, context), context };
    case 'trace':
      return {
        ...runDiagnostic('trace', command.target, command.from, context, command.service),
        context,
      };
    case 'traceroute':
      return { ...runTraceroute(command.target, command.from, context), context };
    case 'flow':
      return { ...runFlow(command.model, command.target, command.from, context), context };
    case 'resolve':
      return { ...runResolve(command.name, command.from, context), context };
    case 'show':
      return { lines: runShow(command.what, command.device, context), context };
    case 'set':
      return runSet(command.property, command.device, command.value, context);
    case 'fail':
    case 'repair':
      return { lines: runFailure(command.kind, command.target, context), context };
    case 'vlan-add':
      return { lines: runVlan('add', command.vlanId, command.device, context), context };
    case 'vlan-remove':
      return { lines: runVlan('remove', command.vlanId, command.device, context), context };
    case 'connect':
      return { lines: runConnect('connect', command.a, command.b), context };
    case 'disconnect':
      return { lines: runConnect('disconnect', command.a, command.b), context };
    case 'link-set':
      return { lines: runLinkSet(command.a, command.b, command.settings), context };
    case 'stp-set':
      return { lines: runStp(command.setting, command.device, context), context };
    case 'subinterface-add':
      return { lines: runSubinterfaceAdd(command.iface, command.device, context), context };
    case 'subinterface-remove':
      return { lines: runSubinterfaceRemove(command.iface, command.device, context), context };
    case 'port-enable':
      return { lines: runPort('enable', command.port, command.device, context), context };
    case 'port-disable':
      return { lines: runPort('disable', command.port, command.device, context), context };
    case 'interface-set':
      return { lines: runInterface(command.iface, command.setting, command.device, context), context };
    case 'route-add':
      return {
        lines: runRoute('add', command.destination, command.nextHop, command.device, context, command.backup),
        context,
      };
    case 'route-remove':
      return {
        lines: runRoute('remove', command.destination, command.nextHop, command.device, context),
        context,
      };
    case 'rule-add':
      return { lines: runRuleAdd(command, context), context };
    case 'rule-remove':
      return { lines: runRuleRemove(command.position, command.device, context), context };
    case 'forward-add':
      return { lines: runForwardAdd(command, context), context };
    case 'forward-remove':
      return { lines: runForwardRemove(command.position, command.device, context), context };
    case 'record-add':
      return { lines: runRecordAdd(command, context), context };
    case 'record-remove':
      return { lines: runRecordRemove(command.record, command.device, context), context };
    case 'unknown': {
      const lines = [err(`unknown command: "${command.input}"`)];
      if (command.suggestion) lines.push(muted(`  ${command.suggestion}`));
      lines.push(muted('  type "help" for the command list'));
      return { lines, context };
    }
  }
}
