/**
 * Router on a stick: the sub-interfaces of router and firewall ports, and the
 * native VLAN of switch trunks.
 *
 * The network of most tests, the one of the documentation fixture
 * building-router-on-a-stick, built here in code:
 *
 *   PC-1 (DHCP) ─── 1 ┐                     ┌ port 1  192.168.1.1/24 (untagged)
 *   PC-2 (DHCP) ─── 2 │                     │   1.10  192.168.10.1/24, DHCP .100-.199
 *   PC-3 ────────── 5 ├ SW-1 ═ 24 ══ trunk ═╡   1.20  192.168.20.1/24
 *   Server-1 ────── 9 ┘ 192.168.1.2         │   1.30  192.168.30.1/24
 *                                           └ R-1 port 2  203.0.113.2/30, NAT ── Internet 203.0.113.1
 *
 * SW-1: ports 1 and 2 in VLAN 10, port 5 in VLAN 20, port 9 in VLAN 30, port
 * 24 a trunk carrying every VLAN. PC-3 is 192.168.20.10, Server-1 (a web
 * server) 192.168.30.10, both with gateway .1.
 */

import { describe, it, expect } from 'vitest';
import type { NetworkConnection, NetworkDevice, Port, SubInterface } from '@/types';
import { device, forward, host, link, nic, port, route, rule, switchWith, topo } from '@/test/networkFixtures';
import type { Topology, TraceResult } from './types';
import {
  bindingFor,
  boundInterface,
  cabledInterface,
  firstFreeInterface,
  interfacePhrase,
  listInterfaces,
  normalizeBindings,
  requiresExplicitBinding,
  subInterfaceAt,
  subInterfacesOf,
} from './interfaces';
import type { DeviceInterface } from './interfaces';
import { interfaceOn } from './frames';
import { describePortVlan, isVlanAware, portVlanMode } from './vlan';
import { traceRoute } from './trace';
import { planAndEvaluateFlow } from './flows';
import { senderView } from './icmp';
import { traceroute } from './traceroute';
import { resolveOnLink } from './l2';
import { hasInterfaceAddresses, ownedAddresses, primaryAddress, routingTable } from './addressing';
import { addressConflicts, heldAddresses } from './conflicts';
import { resolveEndpoint } from './topology';
import { deadInterfaces, withFailures } from './failures';
import { evaluateFirewall } from './firewall';
import { describeForward, doesNat, forwardAddress, forwardProblem, matchForward, natAddress, publications } from './nat';
import { poolOf, poolProblem, resolveDhcp } from './dhcp';
import { spanningTree } from './stp';

const MASK = '255.255.255.0';

/** The sub-interfaces of R-1 port 1 */
function stickSubs(): SubInterface[] {
  return [
    {
      vlan: 10,
      ip: '192.168.10.1',
      subnet: MASK,
      dhcpServer: { start: '192.168.10.100', end: '192.168.10.199', gateway: '192.168.10.1' },
    },
    { vlan: 20, ip: '192.168.20.1', subnet: MASK },
    { vlan: 30, ip: '192.168.30.1', subnet: MASK },
  ];
}

interface StickOptions {
  /** Port 24 of SW-1, the trunk to R-1 */
  trunk?: Partial<Port>;
  /** Port 1 of R-1, the stick */
  stick?: Partial<Port>;
  /** R-1 itself */
  router?: Partial<NetworkDevice>;
  /** More devices and cables */
  devices?: NetworkDevice[];
  connections?: NetworkConnection[];
  /** More ports of SW-1 */
  switchPorts?: Port[];
}

/** An end device whose card takes its address from DHCP */
function dhcpHost(id: string, label: string): NetworkDevice {
  return device({ id, label, nics: [nic({ dhcp: true, subnet: '' })], subnet: '' });
}

function routerOnAStick(options: StickOptions = {}): Topology {
  const { trunk = {}, stick = {}, router = {}, devices = [], connections = [], switchPorts = [] } = options;
  return topo(
    [
      device({
        id: 'r1',
        label: 'R-1',
        type: 'Router',
        ip: '192.168.1.1',
        gateway: '203.0.113.1',
        ports: [
          port(1, { name: 'Trunk to SW-1', ip: '192.168.1.1', subnet: MASK, subinterfaces: stickSubs(), ...stick }),
          port(2, { name: 'To the Internet', ip: '203.0.113.2', subnet: '255.255.255.252', nat: true }),
        ],
        ...router,
      }),
      device({
        id: 'inet',
        label: 'Internet',
        type: 'Cloud',
        templateId: 'tpl-cloud',
        ip: '203.0.113.1',
        subnet: '255.255.255.252',
        nics: [nic({ ip: '203.0.113.1', subnet: '255.255.255.252' })],
      }),
      switchWith(
        'sw1',
        [
          port(1, { vlan: 10 }),
          port(2, { vlan: 10 }),
          port(5, { vlan: 20 }),
          port(9, { vlan: 30 }),
          port(24, { portType: 'trunk', ...trunk }),
          ...switchPorts,
        ],
        { label: 'SW-1', ip: '192.168.1.2', gateway: '192.168.1.1' }
      ),
      dhcpHost('pc1', 'PC-1'),
      dhcpHost('pc2', 'PC-2'),
      host('pc3', '192.168.20.10', '192.168.20.1', { label: 'PC-3' }),
      host('srv1', '192.168.30.10', '192.168.30.1', {
        label: 'Server-1',
        type: 'Server',
        templateId: 'tpl-webserver',
      }),
      ...devices,
    ],
    [
      link('pc1', 'sw1', { sourceNic: 'nic-1', targetPort: 1 }),
      link('pc2', 'sw1', { sourceNic: 'nic-1', targetPort: 2 }),
      link('pc3', 'sw1', { sourceNic: 'nic-1', targetPort: 5 }),
      link('srv1', 'sw1', { sourceNic: 'nic-1', targetPort: 9 }),
      link('sw1', 'r1', { id: 'trunk', sourcePort: 24, targetPort: 1 }),
      link('r1', 'inet', { id: 'wan', sourcePort: 2, targetNic: 'nic-1' }),
      ...connections,
    ]
  );
}

/** A static host on SW-1, in the VLAN of the access port it is plugged into */
function staticHost(id: string, label: string, ip: string, gateway: string, swPort: number, vlan?: number) {
  return {
    devices: [host(id, ip, gateway, { label })],
    connections: [link(id, 'sw1', { sourceNic: 'nic-1', targetPort: swPort })],
    switchPorts: [port(swPort, vlan === undefined ? {} : { vlan })],
  };
}

const byId = (t: Topology, id: string): NetworkDevice => t.devices.find(d => d.id === id) as NetworkDevice;

/** "R-1 (routed: …)" for every hop */
const way = (trace: TraceResult): string[] =>
  trace.hops.map(hop => (hop.note ? `${hop.label} (${hop.note})` : hop.label));

const keys = (interfaces: DeviceInterface[]): string[] => interfaces.map(iface => iface.key);

// ---------- the interface model ----------

describe('sub-interfaces in the interface model', () => {
  it('follow their port, in VLAN order, before the cards', () => {
    const r1 = device({
      id: 'r1',
      type: 'Router',
      ports: [
        port(1, { subinterfaces: [{ vlan: 30 }, { vlan: 10 }, { vlan: 20 }] }),
        port(2),
      ],
      nics: [nic()],
    });
    expect(keys(listInterfaces(r1))).toEqual(['port:1', 'port:1.10', 'port:1.20', 'port:1.30', 'port:2', 'nic:nic-1']);
    const [, sub] = listInterfaces(r1);
    expect(sub).toMatchObject({ kind: 'sub', key: 'port:1.10', label: 'port 1.10', vlan: 10, enabled: true, ip: '' });
    expect(interfacePhrase(sub)).toBe('port 1.10');
    expect(interfaceOn(sub, { ...r1, label: 'R-1' })).toBe('port 1.10 on R-1');
  });

  it('carry their own address and are on when both they and their port are', () => {
    const subs: SubInterface[] = [
      { vlan: 10, ip: '192.168.10.1', subnet: MASK },
      { vlan: 20, ip: '192.168.20.1', enabled: false },
    ];
    const on = device({ id: 'r1', type: 'Router', ports: [port(1, { subinterfaces: subs })] });
    expect(listInterfaces(on).map(i => [i.key, i.enabled, i.ip, i.subnet])).toEqual([
      ['port:1', true, '', ''],
      ['port:1.10', true, '192.168.10.1', MASK],
      ['port:1.20', false, '192.168.20.1', ''],
    ]);
    const off = device({ id: 'r1', type: 'Router', ports: [port(1, { enabled: false, subinterfaces: subs })] });
    expect(listInterfaces(off).map(i => i.enabled)).toEqual([false, false, false]);
  });

  it('exist on routers and firewalls only', () => {
    const ports = [port(1, { subinterfaces: [{ vlan: 10, ip: '10.0.10.1' }] })];
    for (const type of ['Router', 'Firewall', 'Edge Router']) {
      expect(keys(listInterfaces(device({ id: 'x', type, ports })))).toEqual(['port:1', 'port:1.10']);
    }
    for (const type of ['Switch', 'Server', 'PC', 'Access Point']) {
      const other = device({ id: 'x', type, ports });
      expect(keys(listInterfaces(other))).toEqual(['port:1']);
      expect(subInterfacesOf(other, ports[0])).toEqual([]);
      expect(ownedAddresses(other)).toEqual([]);
    }
  });

  it('leave out an entry with no valid VLAN, and a VLAN the port has already', () => {
    const r1 = device({
      id: 'r1',
      type: 'Router',
      ports: [
        port(1, {
          subinterfaces: [
            { vlan: 10, ip: '10.0.10.1' },
            { vlan: 10, ip: '10.0.11.1' },
            { vlan: 0 },
            { vlan: 4095 },
            { vlan: 2.5 },
          ],
        }),
      ],
    });
    expect(listInterfaces(r1).map(i => [i.key, i.ip])).toEqual([
      ['port:1', ''],
      ['port:1.10', '10.0.10.1'],
    ]);
  });

  it('never take a cable: binding is to the port', () => {
    const t = routerOnAStick();
    const r1 = byId(t, 'r1');
    const trunkCable = t.connections.find(c => c.id === 'trunk') as NetworkConnection;
    expect(boundInterface(trunkCable, r1)?.key).toBe('port:1');
    // a new cable takes the lowest free port, never a sub-interface
    expect(firstFreeInterface(r1, t.connections)).toBeUndefined();
    const roomy = { ...r1, ports: [...(r1.ports ?? []), port(3)] };
    expect(firstFreeInterface(roomy, t.connections)?.key).toBe('port:3');
    // an unbound end is bound to a port; nothing is ever bound to `port:1.10`
    const loose = [link('sw1', 'r1', { id: 'loose', sourcePort: 24 })];
    const bound = normalizeBindings([roomy, byId(t, 'sw1')], loose);
    expect(bound[0].targetPort).toBe(1);
    const sub = subInterfaceAt(r1, 1, 10) as DeviceInterface;
    expect(bindingFor('target', sub)).toEqual({ targetPort: undefined, targetNic: undefined });
    expect(cabledInterface(sub).key).toBe('port:1');
  });

  it('with a zone make a firewall bound by hand only', () => {
    const fw = (subs: SubInterface[]) =>
      device({ id: 'fw', type: 'Firewall', ports: [port(1, { subinterfaces: subs }), port(2)] });
    expect(requiresExplicitBinding(fw([{ vlan: 10 }]))).toBe(false);
    expect(requiresExplicitBinding(fw([{ vlan: 10, securityZone: 'trust' }]))).toBe(true);
  });
});

// ---------- the native VLAN of a trunk ----------

describe('the native VLAN', () => {
  it('is part of how a trunk port reads, VLAN 1 unless it names another', () => {
    expect(portVlanMode(port(1, { portType: 'trunk' }))).toEqual({ kind: 'trunk', vlans: [], native: 1 });
    expect(portVlanMode(port(1, { portType: 'trunk', nativeVlan: 99 }))).toEqual({
      kind: 'trunk',
      vlans: [],
      native: 99,
    });
    expect(portVlanMode(port(1, { portType: 'trunk', vlan: [10, 20], nativeVlan: 10 }))).toMatchObject({ native: 10 });
    // what is not a VLAN is VLAN 1
    expect(portVlanMode(port(1, { portType: 'trunk', nativeVlan: 0 }))).toMatchObject({ native: 1 });
    expect(portVlanMode(port(1, { portType: 'trunk', nativeVlan: 5000 }))).toMatchObject({ native: 1 });
    // an access port has none
    expect(portVlanMode(port(1, { vlan: 10, nativeVlan: 99 }))).toEqual({ kind: 'access', vlan: 10, explicit: true });
  });

  it('is said when it is not 1', () => {
    expect(describePortVlan(portVlanMode(port(1, { portType: 'trunk', nativeVlan: 99 })))).toBe(
      'a trunk carrying every VLAN with native VLAN 99'
    );
    expect(describePortVlan(portVlanMode(port(1, { portType: 'trunk', vlan: [10], nativeVlan: 1 })))).toBe(
      'a trunk carrying VLANs [10]'
    );
  });

  it('other than 1 makes the switch VLAN-aware', () => {
    expect(isVlanAware(switchWith('sw', [port(1, { portType: 'trunk', nativeVlan: 99 })]))).toBe(true);
    expect(isVlanAware(switchWith('sw', [port(1, { portType: 'trunk', nativeVlan: 1 })]))).toBe(false);
    expect(isVlanAware(switchWith('sw', [port(1, { nativeVlan: 99 })]))).toBe(false);
  });

  /** PC-1 straight on trunk port 1 of SW-A, PC-2 on port 2 in VLAN 99 */
  const hostOnTrunk = (trunk: Partial<Port>) =>
    topo(
      [
        host('pc1', '10.0.0.1', '', { label: 'PC-1' }),
        host('pc2', '10.0.0.2', '', { label: 'PC-2' }),
        switchWith('swa', [port(1, { portType: 'trunk', ...trunk }), port(2, { vlan: 99 })], { label: 'SW-A' }),
      ],
      [
        link('pc1', 'swa', { sourceNic: 'nic-1', targetPort: 1 }),
        link('pc2', 'swa', { sourceNic: 'nic-1', targetPort: 2 }),
      ]
    );

  it('takes what comes in untagged, and leaves untagged', () => {
    const native99 = hostOnTrunk({ nativeVlan: 99 });
    expect(way(traceRoute('pc1', 'pc2', native99))).toEqual(['PC-1', 'SW-A (VLAN 99)', 'PC-2']);
    // the way back leaves the trunk untagged: PC-1 does not see a tag
    expect(way(traceRoute('pc2', 'pc1', native99))).toEqual(['PC-2', 'SW-A (VLAN 99)', 'PC-1']);
    // with the native VLAN 1 the same host is in VLAN 1
    const native1 = traceRoute('pc1', 'pc2', hostOnTrunk({}));
    expect(native1.verdict).toBe('blocked');
    expect(native1.failureReason).toBe(
      'VLAN 1 does not leave through port 2 on SW-A: it is an access port in VLAN 99'
    );
  });

  it('that the trunk does not carry refuses untagged traffic', () => {
    const result = traceRoute('pc1', 'pc2', hostOnTrunk({ vlan: [10, 20], nativeVlan: 99 }));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe(
      'port 1 on SW-A is a trunk carrying VLANs [10,20] with native VLAN 99: untagged traffic from PC-1 is not carried'
    );
  });

  /**
   * PC-A on SW-1 (VLAN 1), PC-B on SW-2 (VLAN 99); SW-1 port 24 and SW-2
   * port 1 are the two ends of a trunk
   */
  const twoSwitches = (native1: number | undefined, native2: number | undefined) =>
    topo(
      [
        host('pca', '10.0.0.1', '', { label: 'PC-A' }),
        host('pcb', '10.0.0.2', '', { label: 'PC-B' }),
        switchWith('sw1', [port(1), port(2, { vlan: 10 }), port(24, { portType: 'trunk', nativeVlan: native1 })], {
          label: 'SW-1',
        }),
        switchWith('sw2', [port(1, { portType: 'trunk', nativeVlan: native2 }), port(2, { vlan: 99 })], {
          label: 'SW-2',
        }),
      ],
      [
        link('pca', 'sw1', { sourceNic: 'nic-1', targetPort: 1 }),
        link('sw1', 'sw2', { sourcePort: 24, targetPort: 1 }),
        link('pcb', 'sw2', { sourceNic: 'nic-1', targetPort: 2 }),
      ]
    );

  it('that differs at the two ends of a cable moves untagged frames into another VLAN, and says so', () => {
    const drawing = twoSwitches(undefined, 99);
    const there = traceRoute('pca', 'pcb', drawing);
    const mismatch =
      'native VLAN mismatch between port 24 on SW-1 (VLAN 1) and port 1 on SW-2 (VLAN 99): untagged frames change VLAN';
    expect(there.verdict).toBe('success');
    expect(way(there)).toEqual(['PC-A', 'SW-1 (VLAN 1)', `SW-2 (VLAN 99; ${mismatch})`, 'PC-B']);
    expect(there.notes).toContain(mismatch);

    const back = traceRoute('pcb', 'pca', drawing);
    expect(back.verdict).toBe('success');
    expect(back.notes).toContain(
      'native VLAN mismatch between port 1 on SW-2 (VLAN 99) and port 24 on SW-1 (VLAN 1): untagged frames change VLAN'
    );
  });

  it('that is the same at both ends keeps every VLAN apart', () => {
    const result = traceRoute('pca', 'pcb', twoSwitches(99, 99));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('VLAN 1 does not leave through port 2 on SW-2: it is an access port in VLAN 99');
    expect(result.notes.some(note => note.includes('native VLAN mismatch'))).toBe(false);
  });

  it('goes round a loop like any VLAN: a storm in the native VLAN', () => {
    // two cables between two switches with spanning tree off, every trunk
    // with native VLAN 99, a host straight on a trunk port of each
    const trunk99 = { portType: 'trunk' as const, nativeVlan: 99 };
    const off = { stp: { enabled: false } };
    const drawing = topo(
      [
        host('pc1', '10.0.0.1', '', { label: 'PC-1' }),
        host('pc2', '10.0.0.2', '', { label: 'PC-2' }),
        switchWith('swa', [1, 2, 3].map(id => port(id, trunk99)), { label: 'SW-A', ...off }),
        switchWith('swb', [1, 2, 3].map(id => port(id, trunk99)), { label: 'SW-B', ...off }),
      ],
      [
        link('swa', 'swb', { id: 'a', sourcePort: 1, targetPort: 1 }),
        link('swa', 'swb', { id: 'b', sourcePort: 2, targetPort: 2 }),
        link('pc1', 'swa', { sourceNic: 'nic-1', targetPort: 3 }),
        link('pc2', 'swb', { sourceNic: 'nic-1', targetPort: 3 }),
      ]
    );
    expect(spanningTree(drawing).storms.map(storm => storm.vlans)).toEqual([[1, 99]]);
    const result = traceRoute('pc1', 'pc2', drawing);
    expect(result.verdict).toBe('blocked');
    // (VLAN 99 is written nowhere but as the native VLAN of the trunks)
    expect(result.failureReason).toBe('loop without spanning tree: broadcast storm in VLAN 99 on SW-A, SW-B');
  });
});

// ---------- layer 2: the VLAN tag picks the sub-interface ----------

describe('a frame reaching a port with sub-interfaces', () => {
  it('arrives on the sub-interface of its tag, and is routed out of another one', () => {
    const t = routerOnAStick();
    const result = traceRoute('pc3', 'srv1', t);
    expect(result.verdict).toBe('success');
    expect(way(result)).toEqual([
      'PC-3',
      'SW-1 (VLAN 20)',
      'R-1 (routed: 192.168.30.0/24 is on port 1.30)',
      'SW-1 (VLAN 30)',
      'Server-1',
    ]);
    // the reply goes back the same way: out of 1.20, tagged, into VLAN 20
    const flow = planAndEvaluateFlow('web', 'pc3', 'srv1', t);
    expect(flow.verdict).toBe('success');
    expect(way(flow.legs[1].trace)).toEqual([
      'Server-1',
      'SW-1 (VLAN 30)',
      'R-1 (routed: 192.168.20.0/24 is on port 1.20)',
      'SW-1 (VLAN 20)',
      'PC-3',
    ]);
  });

  it('is said to have arrived on it', () => {
    const t = routerOnAStick();
    const pc3 = byId(t, 'pc3');
    const result = resolveOnLink({
      topo: t,
      from: pc3,
      egress: listInterfaces(pc3)[0],
      wantIp: '192.168.20.1',
      purpose: 'next-hop',
      target: byId(t, 'srv1'),
      packet: { sourceIp: '192.168.20.10', destinationIp: '192.168.30.10', service: 'ping', returnTraffic: false },
      sender: { ip: '192.168.20.10', mask: MASK, uses: 'PC-3 uses gateway 192.168.20.1' },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.device.id).toBe('r1');
      expect(result.arrival?.key).toBe('port:1.20');
      expect(result.departure?.key).toBe('nic:nic-1');
    }
  });

  it('untagged, arrives on the port itself: its address is the untagged network', () => {
    // SW-1 speaks from VLAN 1, the native VLAN of its trunk
    const result = traceRoute('sw1', 'r1', routerOnAStick());
    expect(result.verdict).toBe('success');
    expect(way(result)).toEqual(['SW-1', 'R-1']);
  });

  it('untagged, is dropped when the port has no address', () => {
    // (R-1 keeps 192.168.1.1 as the address of the device)
    const result = traceRoute('sw1', 'r1', routerOnAStick({ stick: { ip: '', subnet: '' } }));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('port 1 on R-1 has no address for untagged traffic');
    expect(result.hops.map(h => [h.label, h.status])).toEqual([
      ['SW-1', 'forwarded'],
      ['R-1', 'blocked'],
    ]);
  });

  it('with a tag no sub-interface has, is dropped', () => {
    // PC-4 is on the network of port 1, plugged into a port of VLAN 40
    const pc4 = staticHost('pc4', 'PC-4', '192.168.1.50', '192.168.1.1', 6, 40);
    const result = traceRoute('pc4', 'r1', routerOnAStick(pc4));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('R-1 has no sub-interface for VLAN 40 on port 1');
    expect(result.hops.map(h => [h.label, h.status])).toEqual([
      ['PC-4', 'forwarded'],
      ['SW-1', 'forwarded'],
      ['R-1', 'blocked'],
    ]);
  });

  it('for a sub-interface switched off, is dropped', () => {
    const subs = stickSubs().map(sub => (sub.vlan === 20 ? { ...sub, enabled: false } : sub));
    const result = traceRoute('pc3', 'srv1', routerOnAStick({ stick: { subinterfaces: subs } }));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('port 1.20 on R-1 is disabled');
  });

  it('with its port switched off, names the port in both directions: that is the switch to flip', () => {
    // (no default route: with one, R-1 would send the packet that way, as a real router does)
    const t = routerOnAStick({ stick: { enabled: false }, router: { gateway: '' } });
    expect(traceRoute('pc3', 'srv1', t).failureReason).toBe('port 1 on R-1 is disabled');
    expect(traceRoute('r1', 'pc3', t).failureReason).toBe('port 1 on R-1 is disabled');
    // a sub-interface switched off under a port that is on keeps its own name
    const subs = stickSubs().map(sub => (sub.vlan === 20 ? { ...sub, enabled: false } : sub));
    const one = routerOnAStick({ stick: { subinterfaces: subs }, router: { gateway: '' } });
    expect(traceRoute('r1', 'pc3', one).failureReason).toBe('port 1.20 on R-1 is disabled');
  });

  it('is checked against the gateway of the host by the sub-interface it arrives on', () => {
    const pc4 = staticHost('pc4', 'PC-4', '192.168.20.11', '192.168.20.254', 6, 20);
    const result = traceRoute('pc4', 'srv1', routerOnAStick(pc4));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('PC-4 uses gateway 192.168.20.254, but R-1 port 1.20 on its network is 192.168.20.1');
  });

  it('by a cable not attached to a port is taken, with the note that says so', () => {
    const t = routerOnAStick();
    const loose = {
      ...t,
      connections: t.connections.map(c => (c.id === 'trunk' ? { ...c, targetPort: undefined } : c)),
    };
    const result = traceRoute('pc3', 'r1', loose);
    expect(result.verdict).toBe('success');
    expect(result.notes).toContain('link SW-1–R-1 has no port binding on R-1: per-port rules skipped');
  });

  it('on a router without sub-interfaces is what it always was (the VLANs of the device)', () => {
    // no sub-interfaces: the router declares VLAN 20, the old way, and takes the tagged frame
    const t = routerOnAStick({ stick: { subinterfaces: undefined, ip: '192.168.20.1' }, router: { vlan: [20] } });
    expect(traceRoute('pc3', 'r1', t).verdict).toBe('success');
    const undeclared = traceRoute('pc3', 'r1', routerOnAStick({ stick: { subinterfaces: undefined, ip: '192.168.20.1' } }));
    expect(undeclared.failureReason).toBe(
      'R-1 receives traffic tagged VLAN 20 (port 24 on SW-1 is a trunk) and does not expect a tag'
    );
  });

  it('from a router put in a VLAN the old way, cabled straight to it, arrives on that sub-interface both ways', () => {
    // R-2 declares VLAN 20 at device level: its frames count as tagged 20,
    // as a switch trunk takes them, so ping works in both directions
    const r2 = device({
      id: 'r2',
      label: 'R-2',
      type: 'Router',
      ip: '192.168.20.2',
      vlan: [20],
      ports: [port(1, { ip: '192.168.20.2', subnet: MASK })],
    });
    const t = routerOnAStick({ devices: [r2], connections: [link('r2', 'r1', { sourcePort: 1, targetPort: 3 })] });
    const r1 = t.devices.find(d => d.id === 'r1')!;
    const direct: Topology = {
      ...t,
      devices: t.devices.map(d =>
        d.id === 'r1' ? { ...r1, ports: [...r1.ports!, port(3, { subinterfaces: [{ vlan: 20, ip: '192.168.20.1', subnet: MASK }] })] } : d
      ),
    };
    // (the stick's own 1.20 is in the same network: take it off so port 3.20 is the only one)
    const only: Topology = {
      ...direct,
      devices: direct.devices.map(d =>
        d.id === 'r1'
          ? { ...d, ports: d.ports!.map(p => (p.id === 1 ? { ...p, subinterfaces: stickSubs().filter(s => s.vlan !== 20) } : p)) }
          : d
      ),
    };
    expect(traceRoute('r2', 'r1', only, { targetIp: '192.168.20.1' }).verdict).toBe('success');
    const ping = planAndEvaluateFlow('ping', 'r1', 'r2', only);
    expect(ping.legs.map(leg => leg.trace.verdict)).toEqual(['success', 'success']);
    // A VLAN the port has no sub-interface for is untagged, as before: the port itself takes it
    const other = { ...only, devices: only.devices.map(d => (d.id === 'r2' ? { ...d, vlan: [40] } : d)) };
    expect(traceRoute('r2', 'r1', other, { targetIp: '192.168.20.1' }).failureReason).toBe(
      'port 3 on R-1 has no address for untagged traffic'
    );
  });
});

describe('a frame sent from a sub-interface', () => {
  it('leaves its port tagged, and the switch takes it into that VLAN', () => {
    const result = traceRoute('r1', 'pc3', routerOnAStick());
    expect(result.verdict).toBe('success');
    expect(result.sourceIp).toBe('192.168.20.1');
    expect(way(result)).toEqual(['R-1', 'SW-1 (VLAN 20)', 'PC-3']);
  });

  it('is refused by a trunk that does not carry its VLAN', () => {
    const result = traceRoute('r1', 'srv1', routerOnAStick({ trunk: { vlan: [10, 20] } }));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('port 24 on SW-1 is a trunk carrying VLANs [10,20]: VLAN 30 is not carried');
  });

  it('is refused by an access port of another VLAN', () => {
    const result = traceRoute('r1', 'pc3', routerOnAStick({ trunk: { portType: 'access', vlan: 10 } }));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('port 24 on SW-1 is an access port in VLAN 10: it drops traffic tagged VLAN 20');
  });

  it('is refused by a host, which does not expect a tag', () => {
    // PC-3 plugged straight into port 3 of R-1, which has its VLAN as a sub-interface
    const t = topo(
      [
        device({
          id: 'r1',
          label: 'R-1',
          type: 'Router',
          ports: [port(3, { subinterfaces: [{ vlan: 20, ip: '192.168.20.1', subnet: MASK }] })],
        }),
        host('pc3', '192.168.20.10', '192.168.20.1', { label: 'PC-3' }),
      ],
      [link('r1', 'pc3', { sourcePort: 3, targetNic: 'nic-1' })]
    );
    const result = traceRoute('r1', 'pc3', t);
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe(
      'PC-3 receives traffic tagged VLAN 20 (port 3 on R-1 is a trunk) and does not expect a tag'
    );
  });

  it('is not spread over the VLANs the router declares, nor is what its port sends untagged', () => {
    // the old declaration of the device next to the sub-interfaces changes nothing
    const t = routerOnAStick({ router: { vlan: [10, 20] } });
    expect(way(traceRoute('r1', 'pc3', t))).toEqual(['R-1', 'SW-1 (VLAN 20)', 'PC-3']);
    // port 1 itself sends untagged: SW-1 hears it in its native VLAN, where it answers
    expect(way(traceRoute('r1', 'sw1', t))).toEqual(['R-1', 'SW-1']);
  });

  it('goes over the cable of its port, and says so when there is none', () => {
    const t = routerOnAStick();
    const bare = topo(
      t.devices,
      t.connections.filter(c => c.id !== 'trunk')
    );
    const r1 = byId(bare, 'r1');
    const result = resolveOnLink({
      topo: bare,
      from: r1,
      egress: subInterfaceAt(r1, 1, 20),
      wantIp: '192.168.20.10',
      purpose: 'deliver',
      target: byId(bare, 'pc3'),
      packet: { sourceIp: '192.168.20.1', destinationIp: '192.168.20.10', service: 'ping', returnTraffic: false },
      sender: { ip: '192.168.20.1', mask: MASK, uses: 'R-1 sends on its own network' },
    });
    expect(result).toMatchObject({ ok: false, reason: 'port 1 on R-1 has no cable attached' });
  });
});

describe('a switch whose trunk has native VLAN 10, facing sub-interface 1.10', () => {
  // The real lesson of a router on a stick: VLAN 10 crosses the cable
  // untagged, reaches port 1 itself and not 1.10
  const native10 = (extra: ReturnType<typeof staticHost> | object = {}) =>
    routerOnAStick({ trunk: { nativeVlan: 10 }, ...extra });

  it('gives the hosts of VLAN 10 a gateway that is not on their port', () => {
    const pc4 = staticHost('pc4', 'PC-4', '192.168.10.20', '192.168.10.1', 3, 10);
    const result = traceRoute('pc4', 'srv1', native10(pc4));
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe(
      'PC-4 uses gateway 192.168.10.1, but R-1 port 1 is 192.168.1.1, outside its network 192.168.10.0'
    );
  });

  it('leaves the DHCP clients of VLAN 10 without the pool of 1.10', () => {
    const t = native10();
    const pc1 = traceRoute('pc1', 'srv1', t);
    expect(pc1.verdict).toBe('error');
    expect(pc1.failureReason).toBe('PC-1 has no address: no DHCP server answers on its network');
  });

  it('tags VLAN 1, which the router has no sub-interface for', () => {
    const result = traceRoute('sw1', 'r1', native10());
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe('R-1 has no sub-interface for VLAN 1 on port 1');
  });

  it('works again with the native VLAN back to 1', () => {
    const pc4 = staticHost('pc4', 'PC-4', '192.168.10.20', '192.168.10.1', 3, 10);
    expect(traceRoute('pc4', 'srv1', routerOnAStick(pc4)).verdict).toBe('success');
  });
});

// ---------- addresses, routes, conflicts ----------

describe('the addresses of sub-interfaces', () => {
  it('are interfaces of the router: connected networks, addresses it owns', () => {
    const r1 = byId(routerOnAStick(), 'r1');
    const connected = routingTable(r1)
      .filter(entry => entry.kind === 'connected')
      .map(entry => entry.out?.iface?.key);
    // (the /30 of port 2 first: the most specific)
    expect(connected).toEqual(['port:2', 'port:1', 'port:1.10', 'port:1.20', 'port:1.30']);
    expect(ownedAddresses(r1)).toEqual(['192.168.1.1', '192.168.10.1', '192.168.20.1', '192.168.30.1', '203.0.113.2']);
    expect(heldAddresses(r1)).toEqual(['192.168.1.1', '192.168.10.1', '192.168.20.1', '192.168.30.1', '203.0.113.2']);
  });

  it('take the routes whose next hop is on their network', () => {
    const r1 = byId(routerOnAStick({ router: { routes: [route('10.50.0.0/16', '192.168.30.254')] } }), 'r1');
    const entry = routingTable(r1).find(e => e.kind === 'static');
    expect(entry?.out?.iface?.key).toBe('port:1.30');
  });

  it('alone make a router addressed, and give it its name', () => {
    const r1 = device({
      id: 'r1',
      type: 'Router',
      ports: [port(1, { subinterfaces: [{ vlan: 20, ip: '192.168.20.1' }] })],
    });
    expect(hasInterfaceAddresses(r1)).toBe(true);
    expect(primaryAddress(r1)).toBe('192.168.20.1');
  });

  it('find the router they are on', () => {
    const t = routerOnAStick();
    expect(resolveEndpoint('192.168.30.1', t)).toEqual({ device: byId(t, 'r1'), ip: '192.168.30.1' });
  });

  it('are in conflict with the same address on another device; one switched off is not', () => {
    const clash = staticHost('pc4', 'PC-4', '192.168.20.1', '', 6, 20);
    const conflicts = addressConflicts(routerOnAStick(clash)).list;
    expect(conflicts.map(c => [c.ip, c.devices.map(d => d.label)])).toEqual([['192.168.20.1', ['R-1', 'PC-4']]]);

    const subs = stickSubs().map(sub => (sub.vlan === 20 ? { ...sub, enabled: false } : sub));
    expect(addressConflicts(routerOnAStick({ ...clash, stick: { subinterfaces: subs } })).list).toEqual([]);
  });

  it('that overlap on one device do not break anything', () => {
    // the windows and the terminal refuse it; the engine just answers
    const subs: SubInterface[] = [
      ...stickSubs(),
      { vlan: 40, ip: '192.168.20.1', subnet: MASK },
      { vlan: 50, ip: '192.168.1.5', subnet: MASK },
    ];
    const t = routerOnAStick({ stick: { subinterfaces: subs } });
    expect(heldAddresses(byId(t, 'r1'))).toContain('192.168.1.5');
    expect(() => traceRoute('pc3', 'srv1', t)).not.toThrow();
    expect(traceRoute('pc3', 'srv1', t).verdict).toBe('success');
  });
});

// ---------- failures ----------

describe('a sub-interface and failures', () => {
  it('is down when its port is', () => {
    const t = withFailures(routerOnAStick(), { devices: [], connections: ['trunk'] });
    expect([...deadInterfaces(byId(t, 'r1'), t).keys()]).toEqual(['port:1', 'port:1.10', 'port:1.20', 'port:1.30']);
    const switchDown = withFailures(routerOnAStick(), { devices: ['sw1'], connections: [] });
    expect(deadInterfaces(byId(switchDown, 'r1'), switchDown).get('port:1.20')).toBe('SW-1 is down');
  });

  it('down takes its routes out: the next one is used instead', () => {
    const routes = [route('10.50.0.0/16', '192.168.30.254'), route('10.50.0.0/16', '203.0.113.1')];
    const t = withFailures(routerOnAStick({ router: { routes } }), { devices: [], connections: ['trunk'] });
    const far = device({ id: 'far', label: 'Far', ip: '10.50.0.10', nics: [nic({ ip: '10.50.0.10' })] });
    const drawing = { ...t, devices: [...t.devices, far], connections: [...t.connections, link('inet', 'far')] };
    const result = traceRoute('r1', 'far', drawing);
    expect(result.notes).toContain(
      'R-1: the route 10.50.0.0/16 via 192.168.30.254 is unusable (link R-1–SW-1 is down), ' +
        'the route 10.50.0.0/16 via 203.0.113.1 is used instead'
    );
  });
});

// ---------- firewall zones ----------

describe('the zone of a sub-interface', () => {
  interface Zoning {
    /** Zone of 1.30 (1.10 is trust, 1.20 dmz) */
    zone30?: SubInterface['securityZone'];
    /** Zone of port 1 itself */
    stick?: Port['securityZone'];
    rules?: ReturnType<typeof rule>[];
  }
  /** FW-1 in place of R-1, PC-4 in VLAN 10 */
  const zoned = ({ zone30, stick, rules }: Zoning = {}) => {
    const zones: Record<number, SubInterface['securityZone']> = { 10: 'trust', 20: 'dmz', 30: zone30 };
    return routerOnAStick({
      stick: { securityZone: stick, subinterfaces: stickSubs().map(sub => ({ ...sub, securityZone: zones[sub.vlan] })) },
      router: { type: 'Firewall', label: 'FW-1', firewallRules: rules },
      ...staticHost('pc4', 'PC-4', '192.168.10.20', '192.168.10.1', 3, 10),
    });
  };

  it('decides as the zone of a port does: from 1.20 to 1.10 on the same port is dmz → trust', () => {
    const t = zoned({ zone30: 'untrust' });
    const denied = traceRoute('pc3', 'pc4', t);
    expect(denied.verdict).toBe('blocked');
    expect(denied.failureReason).toBe('firewall policy on FW-1: dmz → trust denied');
    const allowed = traceRoute('pc4', 'pc3', t);
    expect(allowed.verdict).toBe('success');
    expect(allowed.hops.find(h => h.label === 'FW-1')?.note).toBe(
      'routed: 192.168.20.0/24 is on port 1.20; firewall policy: trust → dmz allowed'
    );
  });

  it('missing is said with the name of the sub-interface', () => {
    const t = zoned({ rules: [rule('allow', 'ping', 'trust', 'any')] });
    const result = traceRoute('srv1', 'pc4', t);
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe(
      'firewall FW-1: no rule allows it, and neither rule 1, which names a zone, nor the zone policy can decide: ' +
        'port 1.30 is in no zone'
    );
  });

  it('is its own, not the one of its port', () => {
    const fw = byId(zoned({ stick: 'untrust' }), 'r1');
    const [stick, sub10, sub20] = listInterfaces(fw);
    const packet = { sourceIp: '192.168.1.50', destinationIp: '192.168.10.20', service: 'ping' as const, returnTraffic: false };
    expect(evaluateFirewall(fw, sub10, sub20, packet)?.text).toBe('firewall policy: trust → dmz allowed');
    expect(evaluateFirewall(fw, stick, sub10, packet)?.text).toBe('firewall policy on FW-1: untrust → trust denied');
  });
});

// ---------- NAT ----------

describe('NAT on a sub-interface', () => {
  it('translates what leaves by it, with its own address', () => {
    const subs = stickSubs().map(sub => (sub.vlan === 30 ? { ...sub, nat: true } : sub));
    const t = routerOnAStick({ stick: { subinterfaces: subs } });
    const sub30 = subInterfaceAt(byId(t, 'r1'), 1, 30);
    expect(doesNat(sub30)).toBe(true);
    expect(natAddress(sub30)).toBe('192.168.30.1');
    expect(doesNat(subInterfaceAt(byId(t, 'r1'), 1, 20))).toBe(false);

    const flow = planAndEvaluateFlow('web', 'pc3', 'srv1', t);
    expect(flow.verdict).toBe('success');
    expect(flow.legs[0].trace.hops.find(h => h.label === 'R-1')?.note).toBe(
      'routed: 192.168.30.0/24 is on port 1.30; NAT: source 192.168.20.10 → 192.168.30.1'
    );
  });

  it('publishes the sub-interface a forward names with its VLAN', () => {
    const forwards = [forward('web', 1, '192.168.30.10', { vlan: 20 })];
    const t = routerOnAStick({ router: { portForwards: forwards } });
    const r1 = byId(t, 'r1');
    expect(forwardAddress(r1, forwards[0])).toBe('192.168.20.1');
    expect(matchForward(r1, 'web', '192.168.20.1')?.number).toBe(1);
    expect(matchForward(r1, 'web', '192.168.1.1')).toBeUndefined();
    expect(publications(t, '192.168.30.10', 'web').map(p => p.address)).toEqual(['192.168.20.1']);
    expect(describeForward(forwards[0])).toBe('forward web from interface 1.20 to 192.168.30.10');
    expect(forwardProblem(r1, forwards[0])).toBeUndefined();

    // PC-3 asks the address of 1.20 for a web page: Server-1 answers
    const result = traceRoute('pc3', 'r1', t, { service: 'web', targetIp: '192.168.20.1' });
    expect(result.verdict).toBe('success');
    expect(way(result)).toEqual([
      'PC-3',
      'SW-1 (VLAN 20)',
      'R-1 (NAT: destination 192.168.20.1 → 192.168.30.10 (port forward 1); routed: 192.168.30.0/24 is on port 1.30)',
      'SW-1 (VLAN 30)',
      'Server-1',
    ]);
  });

  it('says what is wrong with a forward on a sub-interface', () => {
    const subs = [...stickSubs(), { vlan: 40 }];
    const r1 = byId(routerOnAStick({ stick: { subinterfaces: subs } }), 'r1');
    expect(forwardProblem(r1, forward('web', 1, '192.168.30.10', { vlan: 50 }))).toBe('R-1 has no interface 1.50');
    expect(forwardProblem(r1, forward('web', 1, '192.168.30.10', { vlan: 40 }))).toBe(
      'interface 1.40 on R-1 has no address to publish'
    );
    expect(forwardProblem(r1, forward('web', 1, '192.168.20.1', { vlan: 20 }))).toBe(
      '192.168.20.1 is the address of interface 1.20 itself'
    );
    // the port alone, as before
    expect(forwardProblem(r1, forward('web', 7, '192.168.30.10'))).toBe('R-1 has no interface 7');
  });
});

// ---------- DHCP ----------

describe('a DHCP pool on a sub-interface', () => {
  it('serves the clients of its VLAN behind the trunk', () => {
    const resolution = resolveDhcp(routerOnAStick());
    expect(resolution.leases.map(l => [l.deviceId, l.ip, l.gateway, l.server.interfaceKey])).toEqual([
      ['pc1', '192.168.10.100', '192.168.10.1', 'port:1.10'],
      ['pc2', '192.168.10.101', '192.168.10.1', 'port:1.10'],
    ]);
    expect(resolution.pools.map(p => [p.name, p.interfaceKey, p.mask, p.gateway])).toEqual([
      ['R-1 port 1.10', 'port:1.10', MASK, '192.168.10.1'],
    ]);
    expect(resolution.unserved).toEqual([]);
    // and the leased PC-1 reaches Server-1
    expect(way(traceRoute('pc1', 'srv1', routerOnAStick()))).toEqual([
      'PC-1',
      'SW-1 (VLAN 10)',
      'R-1 (routed: 192.168.30.0/24 is on port 1.30)',
      'SW-1 (VLAN 30)',
      'Server-1',
    ]);
  });

  it('hands out the network and the address of its sub-interface', () => {
    const subs = stickSubs().map(sub =>
      sub.vlan === 10 ? { ...sub, dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } } : sub
    );
    const [lease] = resolveDhcp(routerOnAStick({ stick: { subinterfaces: subs } })).leases;
    expect(lease).toMatchObject({ ip: '192.168.10.100', mask: MASK, gateway: '192.168.10.1' });
  });

  it('does not serve another VLAN', () => {
    const pc4 = { ...staticHost('pc4', 'PC-4', '', '', 6, 20), devices: [dhcpHost('pc4', 'PC-4')] };
    const unserved = resolveDhcp(routerOnAStick(pc4)).unserved;
    expect(unserved.map(u => [u.deviceId, u.cause, u.reason])).toEqual([
      ['pc4', 'no-server', 'no DHCP server answers on its network'],
    ]);
  });

  it('is read and checked as the pool of a port is', () => {
    const r1 = byId(routerOnAStick(), 'r1');
    const sub10 = subInterfaceAt(r1, 1, 10) as DeviceInterface;
    expect(poolOf(sub10)).toEqual(stickSubs()[0].dhcpServer);
    expect(poolProblem(r1, sub10, { start: '192.168.20.100', end: '192.168.20.199' })?.text).toBe(
      '192.168.20.100 is outside 192.168.10.0/24, the network of port 1.10 on R-1'
    );
  });
});

// ---------- what the sender sees ----------

describe('a router on a stick that refuses the frame of the sender at its own interface', () => {
  const off = (vlan: number) => stickSubs().map(sub => (sub.vlan === vlan ? { ...sub, enabled: false } : sub));

  it.each([
    ['its port switched off', { stick: { enabled: false } }, 'pc3', 'srv1', 'port 1 on R-1 is disabled'],
    ['the sub-interface switched off', { stick: { subinterfaces: off(30) } }, 'srv1', 'pc3', 'port 1.30 on R-1 is disabled'],
    [
      'no address for untagged traffic',
      { stick: { ip: '', subnet: '' } },
      'sw1',
      'pc3',
      'port 1 on R-1 has no address for untagged traffic',
    ],
  ] as const)('%s: nothing to add, as when the router is down', (_, options, from, to, reason) => {
    const t = routerOnAStick(options);
    const flow = planAndEvaluateFlow('ping', from, to, t);
    expect(flow.failureReason).toBe(`request: ${reason}`);
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'local' });
    const probes = traceroute(t, from, to);
    expect(probes.hops).toEqual([]);
    expect(probes.stopReason).toBe(reason);
  });

  it('with no sub-interface for the VLAN of the sender, says so, not a port of another VLAN', () => {
    const without = (vlan: number) =>
      routerOnAStick({ stick: { subinterfaces: stickSubs().filter(sub => sub.vlan !== vlan) } });
    const t = without(20);
    const flow = planAndEvaluateFlow('ping', 'pc3', 'srv1', t);
    expect(flow.failureReason).toBe('request: R-1 has no sub-interface for VLAN 20 on port 1');
    expect(flow.legs[0].trace.hops.map(h => [h.label, h.status])).toEqual([
      ['PC-3', 'forwarded'],
      ['SW-1', 'forwarded'],
      ['R-1', 'blocked'],
    ]);
    expect(senderView(flow, t)).toEqual({ kind: 'local' });
    expect(traceRoute('srv1', 'pc3', without(30)).failureReason).toBe('R-1 has no sub-interface for VLAN 30 on port 1');
  });

  it('with no sub-interface for VLAN 10, put in VLAN 10 the old way by a cable that is cut: the cut cable is the reason', () => {
    // port 3 of R-1 (192.168.10.1) is on port 23 of SW-1, in VLAN 10: the hosts of VLAN 10 go that way
    const pc4 = staticHost('pc4', 'PC-4', '192.168.10.20', '192.168.10.1', 3, 10);
    const t = routerOnAStick({
      router: {
        ports: [
          port(1, { ip: '192.168.1.1', subnet: MASK, subinterfaces: stickSubs().filter(sub => sub.vlan !== 10) }),
          port(2, { ip: '203.0.113.2', subnet: '255.255.255.252', nat: true }),
          port(3, { ip: '192.168.10.1', subnet: MASK }),
        ],
      },
      devices: pc4.devices,
      connections: [...pc4.connections, link('sw1', 'r1', { id: 'old-way', sourcePort: 23, targetPort: 3 })],
      switchPorts: [...pc4.switchPorts, port(23, { vlan: 10 })],
    });
    expect(traceRoute('pc4', 'srv1', t).verdict).toBe('success');
    const result = traceRoute('pc4', 'srv1', withFailures(t, { devices: [], connections: ['old-way'] }));
    expect(result.failureReason).toBe('link SW-1–R-1 is down');
  });

  it('down, or its trunk cut, is the same', () => {
    for (const t of [
      withFailures(routerOnAStick(), { devices: ['r1'], connections: [] }),
      withFailures(routerOnAStick(), { devices: [], connections: ['trunk'] }),
    ]) {
      expect(senderView(planAndEvaluateFlow('ping', 'pc3', 'srv1', t), t)).toEqual({ kind: 'local' });
    }
  });
});

describe('a router that refuses the frame of the sender for its VLAN', () => {
  // (no sub-interfaces: port 1 is a plain port on the network of VLAN 20)
  const plain = { subinterfaces: undefined, ip: '192.168.20.1' };

  it.each([
    [
      'a plain port on the trunk, the commonest mistake',
      routerOnAStick({ stick: plain }),
      'R-1 receives traffic tagged VLAN 20 (port 24 on SW-1 is a trunk) and does not expect a tag',
    ],
    [
      'put in another VLAN the old way, behind an access port of VLAN 20',
      routerOnAStick({ stick: plain, router: { vlan: [30] }, trunk: { portType: 'access', vlan: 20 } }),
      'VLAN mismatch: R-1 is in VLAN [30] but port 24 on SW-1 is an access port in VLAN 20',
    ],
    [
      'with no interface addresses, answering on the address of the device',
      routerOnAStick({ router: { ip: '192.168.20.1', ports: [port(1), port(2)] } }),
      'R-1 receives traffic tagged VLAN 20 (port 24 on SW-1 is a trunk) and does not expect a tag',
    ],
  ] as const)('%s: nothing to add, as when the router is down', (_, t, reason) => {
    const flow = planAndEvaluateFlow('ping', 'pc3', 'srv1', t);
    expect(flow.failureReason).toBe(`request: ${reason}`);
    expect(flow.legs[0].trace.hops.map(h => [h.label, h.status])).toEqual([
      ['PC-3', 'forwarded'],
      ['SW-1', 'forwarded'],
      ['R-1', 'blocked'],
    ]);
    expect(flow.legs[0].trace.refusedAtInterface).toBe(true);
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'local' });
    const probes = traceroute(t, 'pc3', 'srv1');
    expect(probes.hops).toEqual([]);
    expect(probes.stopReason).toBe(reason);
    // the router itself, pinged on that address, is the same
    const gateway = planAndEvaluateFlow('ping', 'pc3', 'r1', t, { targetIp: '192.168.20.1' });
    expect(gateway.failureReason).toBe(`request: ${reason}`);
    expect(senderView(gateway, t)).toEqual({ kind: 'local' });
  });

  it('further on: the router that hands it the packet says the host is unreachable', () => {
    // PC-9 ─ R-0 (192.168.20.254 on port 6 of SW-1, VLAN 20) ─ SW-1 ═ trunk ═ R-1 (plain port)
    const t = routerOnAStick({
      stick: plain,
      devices: [
        device({
          id: 'r0',
          label: 'R-0',
          type: 'Router',
          routes: [route('192.168.30.0/24', '192.168.20.1')],
          ports: [port(1, { ip: '192.168.20.254', subnet: MASK }), port(2, { ip: '172.16.0.1', subnet: MASK })],
        }),
        host('pc9', '172.16.0.10', '172.16.0.1', { label: 'PC-9' }),
      ],
      connections: [
        link('r0', 'sw1', { sourcePort: 1, targetPort: 6 }),
        link('pc9', 'r0', { sourceNic: 'nic-1', targetPort: 2 }),
      ],
      switchPorts: [port(6, { vlan: 20 })],
    });
    const flow = planAndEvaluateFlow('ping', 'pc9', 'srv1', t);
    expect(flow.failureReason).toBe(
      'request: R-1 receives traffic tagged VLAN 20 (port 24 on SW-1 is a trunk) and does not expect a tag'
    );
    expect(flow.legs[0].trace.refusedAtInterface).toBeUndefined();
    expect(flow.icmp).toMatchObject({ kind: 'host-unreachable', deviceId: 'r0', address: '172.16.0.1' });
    expect(senderView(flow, t)).toEqual({
      kind: 'icmp',
      icmp: 'host-unreachable',
      deviceId: 'r0',
      address: '172.16.0.1',
    });
    const probes = traceroute(t, 'pc9', 'srv1');
    expect(probes.hops.map(hop => [hop.kind, hop.deviceId, hop.address, hop.mark])).toEqual([
      ['router', 'r0', '172.16.0.1', '!H'],
    ]);
  });
});

// ---------- the whole network ----------

describe('the router on a stick of the documentation', () => {
  const t = routerOnAStick();

  it.each([
    ['pc1', 'srv1', 'web'],
    ['pc2', 'pc3', 'ping'],
    ['pc3', 'srv1', 'download'],
    ['pc1', 'inet', 'ping'],
    ['srv1', 'pc2', 'ping'],
    ['sw1', 'pc3', 'ping'],
  ] as const)('%s reaches %s (%s)', (from, to, flow) => {
    expect(planAndEvaluateFlow(flow, from, to, t).verdict).toBe('success');
  });

  it('goes out to the Internet translated by port 2', () => {
    const flow = planAndEvaluateFlow('ping', 'pc3', 'inet', t);
    expect(flow.legs[0].trace.hops.find(h => h.label === 'R-1')?.note).toBe(
      'routed: 203.0.113.0/30 is on port 2; NAT: source 192.168.20.10 → 203.0.113.2'
    );
  });
});
