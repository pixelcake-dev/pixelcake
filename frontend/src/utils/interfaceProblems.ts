/**
 * A port and a network card as they are typed in the window of a device:
 * what is wrong with one (said under its fields while it is typed, and again
 * when the device is saved), and how one is kept (trimmed, without what was
 * left empty). The window edits its ports and cards in place and saves them
 * all together: nothing here knows of React. What is wrong is said in the
 * language of the interface at the moment it is asked.
 *
 * The sub-interfaces of a router or firewall port (a router on a stick) are
 * checked and tidied here too, as part of their port.
 */

import { getT, type Dictionary } from '@/i18n';
import { isValidIP } from '@/utils/ipHelpers';
import {
  isBlankPool,
  nicPoolProblemText,
  portPoolProblemText,
  subPoolProblemText,
  tidyPool,
} from '@/utils/dhcpLabels';
import { dnsServerProblem } from '@/utils/networkConfigValidation';
import { DEFAULT_MASK, formatNetwork, networkContains, networkOf, numberToIp } from '@/engine/addressing';
import { isL3Type } from '@/engine/topology';
import type { Network } from '@/engine/addressing';
import type { NetworkInterfaceCard, Port, SubInterface } from '@/types';

/** Mask given to an addressed port when the field is left empty */
export const DEFAULT_PORT_SUBNET = '255.255.255.0';

/**
 * The ports of a router and of a firewall carry an address; those of a switch
 * do not. The test is the engine's: any type that contains router or
 * firewall, so a custom "Edge Router" counts.
 */
export function portsCarryAddress(deviceType: string): boolean {
  return isL3Type(deviceType);
}

export interface PortProblems {
  /** The address or the mask */
  address?: string;
  vlan?: string;
  /** The DHCP server of the port */
  pool?: string;
  /** The native VLAN of a switch trunk */
  nativeVlan?: string;
}

/** The address of a port or a sub-interface as it is kept: none, or an address with a mask */
function keptAddress(port: Pick<Port, 'ip' | 'subnet'>): Pick<Port, 'ip' | 'subnet'> {
  const ip = (port.ip ?? '').trim();
  const subnet = (port.subnet ?? '').trim();
  return { ip: ip || undefined, subnet: ip ? subnet || DEFAULT_PORT_SUBNET : undefined };
}

/** What is wrong with a port as typed; an empty object when it is fine */
export function portProblems(deviceType: string, port: Port): PortProblems {
  const t = getT();
  const problems: PortProblems = {};
  if (portsCarryAddress(deviceType)) {
    const ip = (port.ip ?? '').trim();
    const subnet = (port.subnet ?? '').trim();
    if (ip && !isValidIP(ip)) problems.address = t.common.validation.notIPv4(ip);
    else if (subnet && !isValidIP(subnet)) problems.address = t.interfaces.problems.notSubnetMask(subnet);
    else if (!ip && subnet) problems.address = t.interfaces.problems.addressOrNoMask;

    const pool = port.dhcpServer;
    if (pool && !isBlankPool(pool)) {
      const problem = portPoolProblemText(deviceType, { ...port, ...keptAddress(port) }, pool);
      if (problem) problems.pool = problem;
    }
  }
  if (deviceType.toLowerCase().includes('switch') && typeof port.vlan === 'number' && !isVlanNumber(port.vlan)) {
    problems.vlan = t.interfaces.problems.notVlan(port.vlan);
  }
  if (!portsCarryAddress(deviceType) && port.nativeVlan !== undefined) {
    const native = nativeVlanProblem(port.nativeVlan);
    if (native) problems.nativeVlan = native;
  }
  return problems;
}

/** What is wrong with the native VLAN typed for a trunk; undefined when it is fine or not set */
export function nativeVlanProblem(nativeVlan: number | undefined): string | undefined {
  if (nativeVlan === undefined) return undefined;
  return isVlanNumber(nativeVlan) ? undefined : getT().interfaces.problems.notVlan(nativeVlan);
}

export interface SubinterfaceProblems {
  /** The VLAN: not a VLAN, or already on another sub-interface of the port */
  vlan?: string;
  /** The address or the mask */
  address?: string;
  /** The DHCP server of the sub-interface */
  pool?: string;
  /** The network is, or overlaps, that of another interface of the same device */
  overlap?: string;
}

/** The network of an addressed interface as kept (a mask left empty is the default one), or undefined */
function keptNetwork(ip: string | undefined, subnet: string | undefined): Network | undefined {
  const address = (ip ?? '').trim();
  if (!address || !isValidIP(address)) return undefined;
  const mask = (subnet ?? '').trim();
  return networkOf(address, mask && isValidIP(mask) ? mask : DEFAULT_MASK);
}

/** True when the two networks share an address: one holds the other */
function networksOverlap(a: Network, b: Network): boolean {
  return networkContains(a, numberToIp(b.address)) || networkContains(b, numberToIp(a.address));
}

/**
 * The first interface of the device, other than the sub-interface asked
 * about (number `index` of `port`), whose network overlaps `network`, as the
 * words of a sentence: `port 2 (192.168.10.0/24)`
 */
function overlappingInterface(
  ports: Port[],
  port: Port,
  index: number,
  nics: NetworkInterfaceCard[],
  network: Network,
  words: Dictionary
): string | undefined {
  const say = words.common.interfaces;
  const clash = (label: string, ip: string | undefined, subnet: string | undefined) => {
    const other = keptNetwork(ip, subnet);
    return other && networksOverlap(network, other) ? `${label} (${formatNetwork(other)})` : undefined;
  };
  for (const candidate of ports) {
    const label = say.portInSentence(candidate.id);
    const found = clash(label, candidate.ip, candidate.subnet);
    if (found) return found;
    const subinterfaces = candidate.subinterfaces ?? [];
    for (let position = 0; position < subinterfaces.length; position++) {
      if (candidate === port && position === index) continue;
      const other = subinterfaces[position];
      const foundSub = clash(`${label}.${other.vlan}`, other.ip, other.subnet);
      if (foundSub) return foundSub;
    }
  }
  for (const nic of nics) {
    const found = clash(say.cardInSentence(nic.name), nic.ip, nic.subnet);
    if (found) return found;
  }
  return undefined;
}

/**
 * What is wrong with sub-interface number `index` of `port`, as typed: its
 * VLAN, its address or mask, its DHCP server, and whether its network is, or
 * overlaps, the network of another interface of the same device (`ports` and
 * `nics` are all of them). An empty object when it is fine. The words are
 * those of the interface, or of `words` (the terminal speaks English whatever
 * the language of the interface is).
 */
export function subinterfaceProblems(
  deviceType: string,
  ports: Port[],
  port: Port,
  index: number,
  nics: NetworkInterfaceCard[] = [],
  words: Dictionary = getT()
): SubinterfaceProblems {
  const t = words;
  const sub = port.subinterfaces?.[index];
  const problems: SubinterfaceProblems = {};
  if (!sub) return problems;
  if (Number.isNaN(sub.vlan)) {
    // (the field was left empty, or holds no number: what was typed is the window's to say)
    problems.vlan = t.interfaces.problems.subVlanMissing;
  } else if (!isVlanNumber(sub.vlan)) {
    problems.vlan = t.interfaces.problems.notVlan(sub.vlan);
  } else if (port.subinterfaces?.some((other, position) => position !== index && other.vlan === sub.vlan)) {
    problems.vlan = t.interfaces.problems.subVlanRepeated(sub.vlan);
  }

  const ip = (sub.ip ?? '').trim();
  const subnet = (sub.subnet ?? '').trim();
  if (ip && !isValidIP(ip)) problems.address = t.common.validation.notIPv4(ip);
  else if (subnet && !isValidIP(subnet)) problems.address = t.interfaces.problems.notSubnetMask(subnet);
  else if (!ip && subnet) problems.address = t.interfaces.problems.addressOrNoMask;

  const pool = sub.dhcpServer;
  if (pool && !isBlankPool(pool)) {
    // The pool is read against the network of the sub-interface, as against that of a port
    const problem = subPoolProblemText(deviceType, port.id, { ...sub, ...keptAddress(sub) }, pool);
    if (problem) problems.pool = problem;
  }

  const network = problems.address ? undefined : keptNetwork(sub.ip, sub.subnet);
  if (network) {
    const other = overlappingInterface(ports, port, index, nics, network, t);
    if (other) problems.overlap = t.interfaces.problems.networkOverlaps(formatNetwork(network), other);
  }
  return problems;
}

/**
 * Whether the network of port `portId`, as it is in `ports`, is, or overlaps,
 * that of a sub-interface of the device (of any port, its own included): the
 * sentence that says so, as `subinterfaceProblems` says it from the side of
 * the sub-interface; undefined when it does not. Two plain ports on one
 * network are not looked at, as the window does not look at them.
 */
export function portOverlapsSubinterface(
  deviceType: string,
  ports: Port[],
  portId: number,
  words: Dictionary = getT()
): string | undefined {
  if (!portsCarryAddress(deviceType)) return undefined;
  const port = ports.find((candidate) => candidate.id === portId);
  const network = port ? keptNetwork(port.ip, port.subnet) : undefined;
  if (!network) return undefined;
  for (const candidate of ports) {
    for (const sub of candidate.subinterfaces ?? []) {
      const other = keptNetwork(sub.ip, sub.subnet);
      if (!other || !networksOverlap(network, other)) continue;
      const peer = `${words.common.interfaces.portInSentence(candidate.id)}.${sub.vlan} (${formatNetwork(other)})`;
      return words.interfaces.problems.networkOverlaps(formatNetwork(network), peer);
    }
  }
  return undefined;
}


/**
 * A port as the device keeps it: names and notes trimmed (none when left
 * empty), an address with its mask or neither, the DHCP range trimmed and
 * not there at all when it was never typed. The same object when nothing
 * changes.
 */
export function tidyPort(deviceType: string, port: Port): Port {
  const patch: Partial<Port> = {
    name: port.name?.trim() || undefined,
    description: port.description?.trim() || undefined,
  };
  if (portsCarryAddress(deviceType)) {
    Object.assign(patch, keptAddress(port));
    if (port.dhcpServer) {
      patch.dhcpServer = isBlankPool(port.dhcpServer) ? undefined : tidyPool(port.dhcpServer);
    }
    if (port.subinterfaces) {
      const kept = port.subinterfaces.map(tidySubinterface);
      patch.subinterfaces = kept.length > 0 ? kept : undefined;
    }
  }
  return withPatch(port, patch);
}

/**
 * A sub-interface as the port keeps it: the notes trimmed, an address with
 * its mask or neither, the DHCP range trimmed and not there at all when it
 * was never typed. The same object when nothing changes.
 */
export function tidySubinterface(sub: SubInterface): SubInterface {
  const pool = sub.dhcpServer;
  return withPatch(sub, {
    ...keptAddress(sub),
    description: sub.description?.trim() || undefined,
    dhcpServer: pool && !isBlankPool(pool) ? tidyPool(pool) : undefined,
  });
}

export interface NicProblems {
  name?: string;
  /** The DNS server the card asks */
  dns?: string;
  /** The DHCP server of the card (a server) */
  pool?: string;
}

/** What is wrong with a card as typed; an empty object when it is fine */
export function nicProblems(nic: NetworkInterfaceCard): NicProblems {
  const problems: NicProblems = {};
  if (!nic.name.trim()) problems.name = getT().interfaces.problems.cardNeedsName;
  // A card on DHCP has no address, no DNS server and no pool of its own
  if (nic.dhcp === true) return problems;
  const dns = dnsServerProblem(nic.dns ?? '');
  if (dns) problems.dns = dns;
  const pool = nic.dhcpServer;
  if (pool && !isBlankPool(pool)) {
    const problem = nicPoolProblemText(tidyNic(nic), pool);
    if (problem) problems.pool = problem;
  }
  return problems;
}

/**
 * A card as the device keeps it: trimmed; on DHCP, with no address, DNS
 * server or pool of its own (they come with the lease); a DHCP range not
 * there at all when it was never typed
 */
export function tidyNic(nic: NetworkInterfaceCard): NetworkInterfaceCard {
  const automatic = nic.dhcp === true;
  const pool = nic.dhcpServer;
  return withPatch(nic, {
    name: nic.name.trim(),
    ip: automatic ? '' : (nic.ip ?? '').trim(),
    subnet: automatic ? '' : (nic.subnet ?? '').trim(),
    gateway: automatic ? '' : (nic.gateway ?? '').trim(),
    dns: automatic ? undefined : nic.dns?.trim() || undefined,
    mac: nic.mac?.trim() || undefined,
    description: nic.description?.trim() || undefined,
    dhcp: automatic ? true : undefined,
    dhcpServer: automatic || !pool || isBlankPool(pool) ? undefined : tidyPool(pool),
  });
}

/**
 * The first thing wrong among the ports and the cards of a device, in the
 * words of the notice that refuses to save it (`Porta 2: …`, `Scheda eth0:
 * …`); undefined when all is fine. The DHCP ranges are not looked at here:
 * `firstPoolProblem` (utils/dhcpLabels) reads them once the addresses are
 * known to be good.
 */
export function firstInterfaceProblem(
  deviceType: string,
  ports: Port[],
  nics: NetworkInterfaceCard[]
): string | undefined {
  const say = getT().interfaces.problems;
  for (const port of ports) {
    const { address, vlan, nativeVlan } = portProblems(deviceType, port);
    const problem = address ?? vlan ?? nativeVlan;
    if (problem) return say.ofPort(port.id, problem);
  }
  if (portsCarryAddress(deviceType)) {
    for (const port of ports) {
      for (let index = 0; index < (port.subinterfaces?.length ?? 0); index++) {
        const { vlan, address, overlap } = subinterfaceProblems(deviceType, ports, port, index, nics);
        const problem = vlan ?? address ?? overlap;
        if (!problem) continue;
        const sub = port.subinterfaces![index];
        // (one without a good VLAN has no name yet: it is named by its place on the port)
        return isVlanNumber(sub.vlan)
          ? say.ofSubinterface(port.id, sub.vlan, problem)
          : say.ofUnnumberedSubinterface(port.id, index + 1, problem);
      }
    }
  }
  const names = new Set<string>();
  for (const nic of nics) {
    const { name, dns } = nicProblems(nic);
    const problem = name ?? dns;
    if (problem) return say.ofCard(nic.name.trim() || nic.id, problem);
    const key = nic.name.trim().toLowerCase();
    if (names.has(key)) return say.sameCardName(nic.name.trim());
    names.add(key);
  }
  return undefined;
}

/** A VLAN a port or a sub-interface can carry: a whole number from 1 to 4094 */
export function isVlanNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 4094;
}

/**
 * What is typed in the VLAN field of a switch port, read: one number on an
 * access port, a list on a trunk. `error` says what cannot be read; `vlan` is
 * then left out, and the port keeps the VLAN it had.
 */
export function readVlanText(
  mode: 'access' | 'trunk',
  text: string
): { vlan: number | number[] | undefined; error?: string } {
  const parts = text
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return { vlan: undefined };
  const say = getT().interfaces.problems;
  const numbers: number[] = [];
  for (const part of parts) {
    const value = /^\d+$/.test(part) ? Number(part) : NaN;
    if (!isVlanNumber(value)) {
      return { vlan: undefined, error: say.notVlan(part) };
    }
    if (!numbers.includes(value)) numbers.push(value);
  }
  if (mode === 'access') {
    if (numbers.length > 1) {
      return { vlan: undefined, error: say.accessPortOneVlan };
    }
    return { vlan: numbers[0] };
  }
  return { vlan: numbers };
}

/**
 * What is typed in the native VLAN field of a trunk, read: one number, as on
 * an access port, but a list is refused in the words of a trunk (it has one
 * native VLAN), not in those of an access port.
 */
export function readNativeVlanText(text: string): { vlan: number | undefined; error?: string } {
  const reading = readVlanText('trunk', text);
  if (reading.error) return { vlan: undefined, error: reading.error };
  const vlans = Array.isArray(reading.vlan) ? reading.vlan : [];
  if (vlans.length > 1) return { vlan: undefined, error: getT().interfaces.problems.nativeVlanOne };
  return { vlan: vlans[0] };
}

/** What the VLAN field shows for the VLAN a port has */
export function vlanText(vlan: Port['vlan']): string {
  if (vlan === undefined) return '';
  return Array.isArray(vlan) ? vlan.join(', ') : String(vlan);
}

/** `item` with `patch` over it, or `item` itself when the patch changes nothing */
function withPatch<T extends object>(item: T, patch: Partial<T>): T {
  const keys = Object.keys(patch) as (keyof T)[];
  const same = keys.every((key) => sameValue(item[key], patch[key]));
  return same ? item : { ...item, ...patch };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
