/**
 * Network Engine — Interfaces
 *
 * A link end attaches to one concrete interface of its device: a Port on
 * switches/routers/firewalls, a NIC on end devices. This module gives both a
 * unified shape and owns the binding rules: which interface a link end uses,
 * which interfaces are free, how unbound ends get bound and how stale or
 * conflicting bindings are dropped.
 *
 * A port of a router or a firewall may also carry sub-interfaces (a router on
 * a stick): one logical interface per VLAN, `port 1.10` for VLAN 10 on port
 * 1. They have addresses, routes, zones, NAT and DHCP pools like any
 * interface, but no cable of their own: a cable is always attached to the
 * port, and the VLAN tag of a frame says which sub-interface it belongs to
 * (see ./l2). On any other device they are ignored.
 *
 * Pure and deterministic: no React, no Zustand, no side effects. Functions
 * never mutate their inputs and return the SAME reference when nothing
 * changed, so callers can cheaply detect a no-op.
 */

import type { NetworkConnection, NetworkDevice, NetworkInterfaceCard, Port, SubInterface } from '@/types';

/** Which end of a connection: its `source` or its `target` device */
export type ConnectionEnd = 'source' | 'target';

interface InterfaceBase {
  /** Unique within the device: `port:3` / `port:3.10` / `nic:nic-1` */
  key: string;
  /** Short English name: `port 3` / `port 3.10` / `eth0` */
  label: string;
  enabled: boolean;
  /** '' when the interface carries no address */
  ip: string;
  /** '' when the interface carries no mask */
  subnet: string;
}

export interface PortInterface extends InterfaceBase {
  kind: 'port';
  port: Port;
}

export interface NicInterface extends InterfaceBase {
  kind: 'nic';
  nic: NetworkInterfaceCard;
}

/**
 * A sub-interface of a router or firewall port: the logical interface of one
 * VLAN on it (see SubInterface). Switched on when both it and its port are.
 */
export interface SubInterfaceView extends InterfaceBase {
  kind: 'sub';
  /** The port it is on: the cables attached there are its cables */
  port: Port;
  sub: SubInterface;
  /** Its VLAN, which is also its number: VLAN 10 on port 1 is `port 1.10` */
  vlan: number;
}

/** A Port, a NIC or a sub-interface seen through one shape */
export type DeviceInterface = PortInterface | NicInterface | SubInterfaceView;

/** An interface a cable can be attached to: a port or a NIC, never a sub-interface */
export type CabledInterface = PortInterface | NicInterface;

/** The link attached to an interface, seen from that interface's device */
export interface InterfaceLink {
  connection: NetworkConnection;
  /** The end of `connection` that sits on the interface's device */
  end: ConnectionEnd;
  /** Device on the other end (undefined when the connection dangles) */
  peer?: NetworkDevice;
  /** Interface the other end is bound to (undefined when unbound) */
  peerInterface?: CabledInterface;
}

/** The four binding fields of a connection */
export type ConnectionBinding = Pick<
  NetworkConnection,
  'sourcePort' | 'sourceNic' | 'targetPort' | 'targetNic'
>;

const portKey = (portId: number): string => `port:${portId}`;
const nicKey = (nicId: string): string => `nic:${nicId}`;

function fromPort(port: Port): PortInterface {
  return {
    kind: 'port',
    key: portKey(port.id),
    label: `port ${port.id}`,
    enabled: port.enabled !== false,
    ip: port.ip ?? '',
    subnet: port.subnet ?? '',
    port,
  };
}

function fromSub(port: Port, sub: SubInterface): SubInterfaceView {
  return {
    kind: 'sub',
    key: `${portKey(port.id)}.${sub.vlan}`,
    label: `port ${port.id}.${sub.vlan}`,
    enabled: port.enabled !== false && sub.enabled !== false,
    ip: sub.ip ?? '',
    subnet: sub.subnet ?? '',
    port,
    sub,
    vlan: sub.vlan,
  };
}

function fromNic(nic: NetworkInterfaceCard): NicInterface {
  return {
    kind: 'nic',
    key: nicKey(nic.id),
    label: nic.name || nic.id,
    enabled: nic.enabled !== false,
    ip: nic.ip ?? '',
    subnet: nic.subnet ?? '',
    nic,
  };
}

/**
 * True when the device routes: a router or a firewall, the forwarding role
 * `router` (see forwardingRole in ./topology, which reads the type the same
 * way). Only these have sub-interfaces.
 */
function routes(device: NetworkDevice): boolean {
  const type = device.type.toLowerCase();
  return type.includes('router') || type.includes('firewall');
}

/** True for a number a sub-interface can have: a VLAN, 1 to 4094 */
function isSubVlan(vlan: unknown): vlan is number {
  return typeof vlan === 'number' && Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094;
}

/**
 * The sub-interfaces of `port`, in VLAN order. None on a device that does not
 * route; an entry without a valid VLAN, or with a VLAN the port already has,
 * is left out.
 */
export function subInterfacesOf(device: NetworkDevice, port: Port): SubInterfaceView[] {
  const subs = port.subinterfaces;
  if (!subs || subs.length === 0 || !routes(device)) return [];
  const vlans = new Set<number>();
  const kept: SubInterface[] = [];
  for (const sub of subs) {
    if (!sub || !isSubVlan(sub.vlan) || vlans.has(sub.vlan)) continue;
    vlans.add(sub.vlan);
    kept.push(sub);
  }
  return kept.sort((a, b) => a.vlan - b.vlan).map(sub => fromSub(port, sub));
}

/** True when `port` of `device` carries sub-interfaces (see subInterfacesOf) */
export function hasSubInterfaces(device: NetworkDevice, port: Port): boolean {
  return (port.subinterfaces?.length ?? 0) > 0 && subInterfacesOf(device, port).length > 0;
}

/** The sub-interface for `vlan` on port `portId` of `device`, if it has one */
export function subInterfaceAt(
  device: NetworkDevice,
  portId: number,
  vlan: number
): SubInterfaceView | undefined {
  const port = device.ports?.find(candidate => candidate.id === portId);
  return port ? subInterfacesOf(device, port).find(sub => sub.vlan === vlan) : undefined;
}

/**
 * Every interface of a device in one list: ports first, each followed by its
 * sub-interfaces, then NICs
 */
export function listInterfaces(device: NetworkDevice): DeviceInterface[] {
  const list: DeviceInterface[] = [];
  for (const port of device.ports ?? []) {
    list.push(fromPort(port));
    if (port.subinterfaces?.length) list.push(...subInterfacesOf(device, port));
  }
  for (const nic of device.nics ?? []) list.push(fromNic(nic));
  return list;
}

/**
 * The interface whose cables `iface` uses: the port of a sub-interface, else
 * the interface itself
 */
export function cabledInterface(iface: DeviceInterface): CabledInterface {
  return iface.kind === 'sub' ? fromPort(iface.port) : iface;
}

/**
 * How a failure message names an interface: `port 3` for ports, `port 3.10`
 * for sub-interfaces, `interface eth0` for NICs.
 */
export function interfacePhrase(iface: DeviceInterface): string {
  return iface.kind === 'nic' ? `interface ${iface.label}` : iface.label;
}

/** The end of `connection` that sits on `deviceId` (source wins on a self-loop) */
export function connectionEndOn(
  connection: NetworkConnection,
  deviceId: string
): ConnectionEnd | undefined {
  if (connection.source === deviceId) return 'source';
  if (connection.target === deviceId) return 'target';
  return undefined;
}

function endDeviceId(connection: NetworkConnection, end: ConnectionEnd): string {
  return end === 'source' ? connection.source : connection.target;
}

function endPort(connection: NetworkConnection, end: ConnectionEnd): number | undefined {
  return end === 'source' ? connection.sourcePort : connection.targetPort;
}

function endNic(connection: NetworkConnection, end: ConnectionEnd): string | undefined {
  return end === 'source' ? connection.sourceNic : connection.targetNic;
}

/** True when the end carries a binding (even one that no longer resolves) */
export function isEndBound(connection: NetworkConnection, end: ConnectionEnd): boolean {
  return endPort(connection, end) !== undefined || endNic(connection, end) !== undefined;
}

/**
 * The interface of `device` that `connection` is bound to. `end` defaults to
 * the end sitting on the device. Undefined when the end is unbound or its
 * binding points at a port/NIC the device does not have. A port binding wins
 * over a NIC binding if corrupt data carries both. Always a port or a NIC:
 * a cable is never attached to a sub-interface.
 */
export function boundInterface(
  connection: NetworkConnection,
  device: NetworkDevice,
  end: ConnectionEnd | undefined = connectionEndOn(connection, device.id)
): CabledInterface | undefined {
  if (!end || endDeviceId(connection, end) !== device.id) return undefined;

  const portId = endPort(connection, end);
  if (portId !== undefined) {
    const port = device.ports?.find(p => p.id === portId);
    if (port) return fromPort(port);
  }
  const nicId = endNic(connection, end);
  if (nicId !== undefined) {
    const nic = device.nics?.find(n => n.id === nicId);
    if (nic) return fromNic(nic);
  }
  return undefined;
}

/**
 * The binding fields that attach `end` to `iface` (or detach it when
 * undefined, or a sub-interface: no cable is attached to one)
 */
export function bindingFor(
  end: ConnectionEnd,
  iface: DeviceInterface | undefined
): Partial<ConnectionBinding> {
  const port = iface?.kind === 'port' ? iface.port.id : undefined;
  const nic = iface?.kind === 'nic' ? iface.nic.id : undefined;
  return end === 'source'
    ? { sourcePort: port, sourceNic: nic }
    : { targetPort: port, targetNic: nic };
}

/** Copy of `connection` with `end` attached to `iface` (detached when undefined) */
function withBinding(
  connection: NetworkConnection,
  end: ConnectionEnd,
  iface: DeviceInterface | undefined
): NetworkConnection {
  const next: NetworkConnection = { ...connection };
  if (end === 'source') {
    delete next.sourcePort;
    delete next.sourceNic;
    if (iface?.kind === 'port') next.sourcePort = iface.port.id;
    if (iface?.kind === 'nic') next.sourceNic = iface.nic.id;
  } else {
    delete next.targetPort;
    delete next.targetNic;
    if (iface?.kind === 'port') next.targetPort = iface.port.id;
    if (iface?.kind === 'nic') next.targetNic = iface.nic.id;
  }
  return next;
}

const ENDS: readonly ConnectionEnd[] = ['source', 'target'];

/**
 * Interface key → the link bound to it, for one device. When corrupt data has
 * two links on the same interface the first connection wins.
 */
export function interfaceLinks(
  device: NetworkDevice,
  devices: NetworkDevice[],
  connections: NetworkConnection[]
): Map<string, InterfaceLink> {
  const devicesById = new Map(devices.map(d => [d.id, d] as const));
  const links = new Map<string, InterfaceLink>();
  for (const connection of connections) {
    for (const end of ENDS) {
      const iface = boundInterface(connection, device, end);
      if (!iface || links.has(iface.key)) continue;
      const peerEnd: ConnectionEnd = end === 'source' ? 'target' : 'source';
      const peer = devicesById.get(endDeviceId(connection, peerEnd));
      links.set(iface.key, {
        connection,
        end,
        peer,
        peerInterface: peer ? boundInterface(connection, peer, peerEnd) : undefined,
      });
    }
  }
  return links;
}

/**
 * Keys of the interfaces of `device` that connections already use.
 * `exceptConnectionId` leaves one connection out (the one being edited).
 */
export function usedInterfaceKeys(
  device: NetworkDevice,
  connections: NetworkConnection[],
  exceptConnectionId?: string
): Set<string> {
  const used = new Set<string>();
  for (const connection of connections) {
    if (exceptConnectionId !== undefined && connection.id === exceptConnectionId) continue;
    for (const end of ENDS) {
      const iface = boundInterface(connection, device, end);
      if (iface) used.add(iface.key);
    }
  }
  return used;
}

/**
 * True when the ports of a device stand for different security policies, so
 * that picking one for the user would be picking a policy: a firewall whose
 * ports, or their sub-interfaces, carry security zones. On these devices a
 * link end is never bound automatically; the user chooses the port (and with
 * it the zone) in the connection inspector, and until then the trace says the
 * zones are not applied.
 */
export function requiresExplicitBinding(device: NetworkDevice): boolean {
  return (
    device.type.toLowerCase().includes('firewall') &&
    (device.ports ?? []).some(
      port =>
        port.securityZone !== undefined ||
        subInterfacesOf(device, port).some(sub => sub.sub.securityZone !== undefined)
    )
  );
}

/**
 * First free interface given the keys already in use: the lowest-numbered
 * free ENABLED port, else the first free enabled NIC in array order; when
 * every free interface is disabled, the first free one; undefined when the
 * device has no interfaces, none is free, or the choice must be the user's
 * (see requiresExplicitBinding).
 */
function pickFreeInterface(
  device: NetworkDevice,
  used: ReadonlySet<string>
): CabledInterface | undefined {
  if (requiresExplicitBinding(device)) return undefined;

  const freePorts = (device.ports ?? [])
    .map(fromPort)
    .filter(iface => !used.has(iface.key))
    .sort((a, b) => a.port.id - b.port.id);
  const freeNics = (device.nics ?? []).map(fromNic).filter(iface => !used.has(iface.key));
  const free: CabledInterface[] = [...freePorts, ...freeNics];
  return free.find(iface => iface.enabled) ?? free[0];
}

/**
 * The interface a new link should attach to on `device`: see
 * pickFreeInterface for the preference order. Undefined when the device has
 * no ports/NICs or all of them are used.
 */
export function firstFreeInterface(
  device: NetworkDevice,
  connections: NetworkConnection[]
): CabledInterface | undefined {
  return pickFreeInterface(device, usedInterfaceKeys(device, connections));
}

/** deviceId → interface keys in use on that device */
type UsedInterfaces = Map<string, Set<string>>;

/** The (lazily created) key set of one device */
function keysOf(used: UsedInterfaces, deviceId: string): Set<string> {
  let keys = used.get(deviceId);
  if (!keys) {
    keys = new Set<string>();
    used.set(deviceId, keys);
  }
  return keys;
}

/** Bind every unbound end of `connection`, claiming keys in `used` */
function bindEnds(
  connection: NetworkConnection,
  devicesById: ReadonlyMap<string, NetworkDevice>,
  used: UsedInterfaces
): NetworkConnection {
  let bound = connection;
  for (const end of ENDS) {
    if (isEndBound(bound, end)) continue;
    const device = devicesById.get(endDeviceId(bound, end));
    if (!device) continue;
    const keys = keysOf(used, device.id);
    const iface = pickFreeInterface(device, keys);
    if (!iface) continue; // no ports/NICs or none free: the end stays unbound
    keys.add(iface.key);
    bound = withBinding(bound, end, iface);
  }
  return bound;
}

/** Record in `used` every interface the connections already resolve to */
function claimExisting(
  connections: NetworkConnection[],
  devicesById: ReadonlyMap<string, NetworkDevice>,
  used: UsedInterfaces
): void {
  for (const connection of connections) {
    for (const end of ENDS) {
      const device = devicesById.get(endDeviceId(connection, end));
      const iface = device ? boundInterface(connection, device, end) : undefined;
      if (device && iface) keysOf(used, device.id).add(iface.key);
    }
  }
}

/**
 * Fill in the missing ends of ONE connection with the first free interface of
 * the respective device, never overwriting an existing binding. `others` are
 * the connections already in the topology (an entry with the same id as
 * `connection` is ignored). Returns the same object when nothing changed.
 */
export function bindConnection(
  connection: NetworkConnection,
  devices: NetworkDevice[],
  others: NetworkConnection[]
): NetworkConnection {
  const devicesById = new Map(devices.map(d => [d.id, d] as const));
  const used: UsedInterfaces = new Map();
  claimExisting(
    [...others.filter(other => other.id !== connection.id), connection],
    devicesById,
    used
  );
  return bindEnds(connection, devicesById, used);
}

/**
 * Bind every unbound end of a whole topology. Existing bindings are reserved
 * first (so an auto-chosen interface never collides with an explicit one
 * further down the list), then unbound ends are filled in connection order,
 * source end before target end. Deterministic: same input, same output.
 * Returns the same array when nothing changed.
 */
export function bindUnboundConnections(
  devices: NetworkDevice[],
  connections: NetworkConnection[]
): NetworkConnection[] {
  const devicesById = new Map(devices.map(d => [d.id, d] as const));
  const used: UsedInterfaces = new Map();
  claimExisting(connections, devicesById, used);

  let changed = false;
  const bound = connections.map(connection => {
    const next = bindEnds(connection, devicesById, used);
    if (next !== connection) changed = true;
    return next;
  });
  return changed ? bound : connections;
}

/**
 * Drop bindings that cannot hold: an end pointing at a port/NIC its device no
 * longer has (or at a missing device) becomes unbound, and when two ends claim
 * the same interface the first connection keeps it and the later one is
 * unbound. An end carrying both a port and a NIC keeps only the one that
 * resolves. Returns the same array when nothing changed.
 */
export function sanitizeBindings(
  devices: NetworkDevice[],
  connections: NetworkConnection[]
): NetworkConnection[] {
  const devicesById = new Map(devices.map(d => [d.id, d] as const));
  const claimed: UsedInterfaces = new Map();

  let changed = false;
  const sanitized = connections.map(connection => {
    let next = connection;
    for (const end of ENDS) {
      if (!isEndBound(next, end)) continue;
      const device = devicesById.get(endDeviceId(next, end));
      const iface = device ? boundInterface(next, device, end) : undefined;
      const keys = device ? keysOf(claimed, device.id) : undefined;

      if (!iface || !keys || keys.has(iface.key)) {
        next = withBinding(next, end, undefined);
        continue;
      }
      keys.add(iface.key);
      const hasBoth = endPort(next, end) !== undefined && endNic(next, end) !== undefined;
      if (hasBoth) next = withBinding(next, end, iface);
    }
    if (next !== connection) changed = true;
    return next;
  });
  return changed ? sanitized : connections;
}

/**
 * Bring a whole topology to the "every link end sits on its own interface"
 * state: bindings that cannot hold are dropped (sanitizeBindings), then every
 * unbound end gets the first free interface (bindUnboundConnections). This is
 * what runs whenever a topology is loaded, so data saved before interface
 * bindings existed is migrated by the same call. Returns the same array when
 * there is nothing to do.
 */
export function normalizeBindings(
  devices: NetworkDevice[],
  connections: NetworkConnection[]
): NetworkConnection[] {
  return bindUnboundConnections(devices, sanitizeBindings(devices, connections));
}
