import type { Dictionary } from '../dictionary';
import { common } from './common';
import { formatCount } from '../numbers';

/** A number of things as English writes it ("14,891") */
const amount = (value: number) => formatCount('en', value);

/** DHCP: the tab, the pool of a port or card, the labels of a lease */

/** What a range is on: a port of a router or of a firewall, a card of a server */
type Kind = 'port' | 'card' | `sub:${string}`;

const unit = (kind: Kind) =>
  kind.startsWith('sub:') ? `port ${kind.slice(4)}` : kind === 'port' ? 'port' : 'card';

/** The tab of the window of the device where its ports, or its cards, are set */
const tabOf = (kind: Kind) => (kind === 'card' ? common.deviceTabs.cards : common.deviceTabs.ports);

const example = (value: string) => `e.g. ${value}`;

export const dhcp: Dictionary['dhcp'] = {
  /** In place of the address of a card on DHCP that got none */
  noLease: 'DHCP: no address',
  /** A leased address and the interface it comes from: `192.168.20.100 from Router-Core, port 2` */
  leaseFrom: (address: string, server: string) => `${address} from ${server}`,
  /** A card on DHCP that has no address, with the reason when there is one (see `unserved`) */
  noAddress: (reason?: string) => (reason ? `No address: ${reason}` : 'No address'),

  /** The two ends of a range: the same fields in the tab and in the panel of an interface */
  firstAddress: 'First address',
  firstAddressPlaceholder: example('192.168.10.100'),
  lastAddress: 'Last address',
  lastAddressPlaceholder: example('192.168.10.199'),
  /** Under the fields of a range nobody typed yet */
  blankRange: 'Type the first and the last address to hand out: a range left empty is not saved.',
  /** Said when the server is switched on and nothing was typed */
  blankRangeError: 'Type the first and the last address to hand out, or untick the DHCP server',

  /** What is wrong with a range as typed: the words that follow “Cannot be used: ” or the name of the interface */
  rangeProblem: {
    client: 'the card takes its own address from DHCP: it cannot hand out addresses too',
    noAddress: (kind: Kind) =>
      `the ${unit(kind)} has no address: the addresses to hand out are those of its network`,
    endsMissing: 'the first and the last address are needed',
    outside: (address: string, kind: Kind, network: string) =>
      `${address} is outside the network of the ${unit(kind)} (${network})`,
    reversed: (first: string, last: string) =>
      `the last address (${last}) comes before the first (${first})`,
  },
  /** The range that stops a device from being saved, in a notice: `Port 2, DHCP server: …` */
  rangeProblemOn: (iface: string, problem: string) => `${iface}, DHCP server: ${problem}`,

  /** What a range that works hands out, and how much of it is taken */
  rangeStatus: (range: {
    gateway?: string;
    dns?: string;
    leased: number;
    free: number;
    size: number;
    /** The interface of the range, when it is disabled */
    disabled?: Kind;
  }) =>
    [
      range.gateway ? `Gateway ${range.gateway}` : 'No gateway for clients',
      ...(range.dns ? [`DNS server ${range.dns}`] : []),
      `${amount(range.leased)} leased, ${amount(range.free)} free of ${amount(range.size)}`,
      ...(range.disabled ? [`${unit(range.disabled)} disabled: it does not answer`] : []),
    ].join(' · '),

  /** Why a card on DHCP has no address: the words that follow “No address: ” */
  unserved: {
    routes: 'a router or a firewall does not take its addresses from DHCP',
    disabled: 'the card is disabled',
    noCable: 'no cable is attached to the card',
    noServer: 'no DHCP server answers on its network',
    /**
     * A broadcast storm keeps the request off the server: the devices of its
     * loop, and the VLANs it takes down there (none: every VLAN)
     */
    storm: (devices: string[], vlans?: number[]) =>
      `a broadcast storm${
        !vlans || vlans.length === 0
          ? ''
          : vlans.length === 1
            ? ` in VLAN ${vlans[0]}`
            : ` in VLANs ${vlans.join(', ')}`
      } on ${devices.join(', ')} (a loop without spanning tree) keeps its request ` +
      'from the DHCP server',
    /**
     * Spanning tree blocks the end of a cable on the only way to the server:
     * `end` names it (see blockedEnd); `vlan`, the VLAN that does not get
     * through (none: the request, whatever its VLAN)
     */
    blocked: (end: string, vlan?: number) =>
      `${vlan === undefined ? 'its request does' : `VLAN ${vlan} does`} not get to the DHCP server: ` +
      `${end}, on the only way there, is blocked by spanning tree`,
    /**
     * The blocked end of a cable: by its port or its card, else by the device
     * at the other end of the cable
     */
    blockedEnd: (end: { device: string; port?: number; card?: string; towards?: string }) =>
      end.port !== undefined
        ? `port ${end.port} of ${end.device}`
        : end.card !== undefined
          ? `card ${end.card} of ${end.device}`
          : `the port of ${end.device} towards ${end.towards ?? 'another device'}`,
    /** The cause is held back, and what holds it back is not known */
    heldBackUnnamed: 'spanning tree or a broadcast storm keeps its request from the DHCP server',
    /** `server`: the device the cable goes to, when it is known */
    unattached: (server?: string) =>
      `the cable to ${server ?? 'the server'} is not assigned to one of its ports, ` +
      'so it is not known which range answers',
    unusable: (server: string, problem: string) =>
      `the range of ${server} cannot be used: ${problem}`,
    unusableUnnamed: 'the range that answers cannot be used',
    usedUp: (server: string, size: number) =>
      `the range of ${server} is used up: ` +
      (size === 1 ? 'its only address is already taken' : `${amount(size)} addresses, all taken`),
    usedUpUnnamed: 'the range that answers is used up',
    /** A range with no address in it that can be given */
    empty: (server: string) => `the range of ${server} has no addresses to hand out`,
  },

  /** The “DHCP” tab of the window of a device */
  panel: {
    intro:
      'A DHCP server hands out an address, a subnet mask and a gateway to the devices on its ' +
      'network whose card is set to “Automatic (DHCP)”, and, when the range gives one, the DNS ' +
      'server to ask about names. The addresses are worked out from the drawing, the same way ' +
      'every time: the devices are served in the order they appear, and each takes the first ' +
      'free address.',

    ranges: {
      title: 'Address ranges',
      noneAddressed: (kind: Kind) =>
        `No ${unit(kind)} has an address: a range hands out the addresses of the network of its ` +
        `${unit(kind)}, so it can only be enabled on a ${unit(kind)} that has one.`,
      goToTab: (kind: Kind) => `Go to the “${tabOf(kind)}” tab`,
      noneServing: (kind: Kind) =>
        `No ${unit(kind)} hands out addresses. Tick the ${unit(kind)} on the network that should get them: ` +
        'a range is suggested, and you can change it.',
      /** The tick of an interface; `iface` as a sentence names it: `port 2`, `card eth0` */
      serverOn: (iface: string) => `DHCP server on ${iface}`,
      /** A field with the interface it is of: two interfaces have the same four fields */
      fieldOf: (field: string, iface: string) => `${field}, ${iface}`,
      gateway: 'Gateway for clients',
      dns: 'DNS server for clients',
      /** In an empty field: nothing is handed out */
      none: 'none',
      unusable: (problem: string) => `Cannot be used: ${problem}.`,
      giveItOne: 'Give it one',
      client: 'It takes its own address from DHCP: it cannot hand out addresses too.',
      noAddress: 'It has no address: the addresses to hand out are those of its network.',
      /** Under the list, when ports without an address are left out of it */
      onlyAddressed: (kind: Kind) =>
        `Only ${unit(kind)}s that have an address are listed. To give one to another ${unit(kind)}, go to the ` +
        `<link>“${tabOf(kind)}” tab</link>.`,
    },

    leases: {
      title: 'Leased addresses',
      none:
        'No address leased: no device on these networks has its card set to “Automatic (DHCP)”.',
      address: 'Address',
      device: 'Device',
      card: 'Card',
      server: 'Leased by',
    },

    warnings: {
      title: 'Warnings',
      unserved: (device: string, card: string, reason: string) =>
        `${device} (${card}) is left without an address: ${reason}.`,
      rivals: (servers: string[]) =>
        `${servers.length === 2 ? 'Two' : amount(servers.length)} DHCP servers on the same network: ` +
        `${servers.join('; ')}. The first that has a free address answers.`,
    },

    notSimulated:
      'A simulated failure in a presentation does not take the address away from whoever had it. ' +
      'Not simulated: DHCP relay to other networks, reservations and lease times.',
  },

  /** The DHCP server in the panel of one port or of one card */
  server: {
    enabled: 'DHCP server enabled',
    enabledHint:
      'The devices on this network whose card is set to “Automatic (DHCP)” take their address, ' +
      'subnet mask and gateway from here; the addresses set manually in the drawing are ' +
      `skipped. Who took which address is shown in the “${common.deviceTabs.dhcp}” tab.`,
    gateway: 'Gateway for clients (optional)',
    gatewayPlaceholder: example('192.168.10.1'),
    dns: 'DNS server for clients (optional)',
    dnsPlaceholder: example('192.168.30.10'),
    dnsHint: 'Empty: none. It can be on another network.',
  },
};
