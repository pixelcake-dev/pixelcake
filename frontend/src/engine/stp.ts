/**
 * Network Engine — Spanning tree
 *
 * Which switch ports are blocked, for one drawing and one set of failures:
 * one tree for all the VLANs, as RSTP (802.1D-2004) works it out once it has
 * settled. See docs of the types below; ./l2 honours it.
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { NetworkConnection, NetworkDevice } from '@/types';
import type { Topology } from './types';
import { isSwitchLike } from './topology';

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

export interface SpanningTree {
  /** The switches that take part, by device id, in drawing order */
  switches: Map<string, StpSwitch>;
  /** The blocked ends, by connection id (a cable can be blocked at both) */
  blocked: Map<string, Set<CableEnd>>;
  storms: StpStorm[];
}

/** Does the device take part? A switch does, unless it is turned off on it */
export function runsSpanningTree(device: NetworkDevice): boolean {
  return isSwitchLike(device) && device.stp?.enabled !== false;
}

/** The spanning tree of a drawing with its failures */
export function spanningTree(topo: Topology): SpanningTree {
  void topo;
  return { switches: new Map(), blocked: new Map(), storms: [] };
}
