/**
 * Network Engine — Types
 *
 * The engine is a PURE TypeScript module: no React, no Zustand, no side
 * effects. It interprets the topology data the canvas already captures
 * (addresses, routes, VLANs, port state, firewall rules and zones) and
 * produces verdicts with human-readable reasons. Nothing in it depends on the
 * browser, so it can run anywhere unchanged, and its inputs map 1:1 to the
 * future Terraform export.
 */

import type { NetworkDevice, NetworkConnection } from '@/types';
import type { NatTranslation } from './nat';
import type { Unroutable } from './l2';

/**
 * What is taken as broken for one evaluation ("what happens if this fails?").
 * Nothing in the drawing changes: the devices and cables are still there,
 * they just carry nothing. See ./failures.
 */
export interface Failures {
  /** Ids of the devices that are down */
  devices: string[];
  /** Ids of the cables that are cut */
  connections: string[];
}

/** Immutable snapshot of the topology the engine evaluates against */
export interface Topology {
  devices: NetworkDevice[];
  connections: NetworkConnection[];
  /** Simulated failures; absent when everything works */
  failures?: Failures;
}

/** Outcome of a reachability evaluation */
export type Verdict = 'success' | 'blocked' | 'unreachable' | 'error';

/** What happened at a single device along the path */
export interface HopResult {
  deviceId: string;
  label: string;
  deviceType: string;
  /** forwarded = transit hop, delivered = final destination, blocked = drop */
  status: 'forwarded' | 'delivered' | 'blocked';
  /** Short English note, e.g. "routed to subnet 10.0.2.0" or "VLAN 10 ok" */
  note?: string;
  /**
   * Id of the cable the packet reached this device by. Undefined on the first
   * hop. Two devices can be joined by more than one cable: this says which.
   */
  viaConnectionId?: string;
}

export interface TraceResult {
  verdict: Verdict;
  /** Hops in order, source first. Empty on 'error'. */
  hops: HopResult[];
  /** Human-readable English reason, present when verdict !== 'success' */
  failureReason?: string;
  /** Non-fatal observations (e.g. "firewall has no zone config: allowed") */
  notes: string[];
  /** Address the packet was sent from (set once both endpoints are valid) */
  sourceIp?: string;
  /** Address the packet was sent to (set once both endpoints are valid) */
  targetIp?: string;
  /**
   * The two addresses as they were where the packet stopped, when NAT changed
   * them on the way: the source the destination saw, the destination the
   * packet ended up with. A reply goes back to the first, from the second.
   */
  seenSourceIp?: string;
  reachedIp?: string;
  /** What the NAT devices on the way remember of this flow, in order */
  translations?: NatTranslation[];
  /** Set when the Internet refused the packet for one of its addresses */
  unroutable?: Unroutable;
  /**
   * The router that answers the dropped packet with an ICMP error, when one
   * does. Absent on success and on drops nobody reports (a firewall rule, the
   * Internet refusing a private address, a storm, a drop before any router).
   */
  icmpFrom?: IcmpOrigin;
  /**
   * Set when the sender's own step ended at a router that refused the frame
   * at its own interface (a port switched off, no sub-interface for the VLAN
   * of the frame or one switched off, no address for untagged traffic,
   * tagged traffic on a port with no sub-interface, a VLAN mismatch at the
   * router), or at a router in the way to a destination the sender took for
   * a neighbour (a router does not pass traffic within one network): the
   * router never took the packet, as if it were down, and the sender finds
   * out by itself (see droppedAtHome in ./icmp)
   */
  refusedAtInterface?: boolean;
  /**
   * Set on a probe of traceroute dropped because its time to live ran out
   * (see TraceOptions.ttl in ./trace): the drop is the probe's own, the
   * packet itself would have gone on
   */
  ttlExpired?: boolean;
}

/**
 * The ICMP error a router sends back about a packet it could not forward:
 * no route to the network, nobody answering on a network it is on, or the
 * time to live run out in a routing loop.
 */
export type IcmpKind = 'net-unreachable' | 'host-unreachable' | 'time-exceeded';

/** Who sends an ICMP error about a dropped packet, and from which address */
export interface IcmpOrigin {
  kind: IcmpKind;
  deviceId: string;
  /**
   * Address the error is sent from: the one of the interface the packet came
   * in by, else the primary address of the device
   */
  address: string;
}

/**
 * Endpoint resolution: a terminal argument ("web-01", "192.168.1.5") resolved
 * against the topology by label (case-insensitive), device id, device.ip or
 * any enabled NIC ip.
 */
export interface ResolvedEndpoint {
  device: NetworkDevice;
  /** The concrete IP the query matched or the device's primary IP ('' if none) */
  ip: string;
}
