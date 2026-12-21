/**
 * What spanning tree does to the traffic: the way a packet takes, the reason
 * it gives when it does not arrive, the note about a port that a failure
 * opened; and what a broadcast storm takes down.
 *
 * The ring of nearly every test, SW-1 the root (drawn first):
 *
 *            SW-1 ── PC-1
 *         a ╱    ╲ b
 *   PC-2 ─ SW-2 ── SW-3 ─ PC-3
 *              c ✕ port 2 of SW-3 is blocked
 */

import { describe, it, expect } from 'vitest';
import { device, host, link, nic, port, switchWith, topo } from '@/test/networkFixtures';
import type { NetworkConnection, NetworkDevice, Port } from '@/types';
import { resolveDhcp } from './dhcp';
import { withFailures } from './failures';
import { planAndEvaluateFlow } from './flows';
import { assessImpact } from './impact';
import { broadcastReach } from './l2';
import { traceRoute } from './trace';
import type { Failures, Topology, TraceResult } from './types';

const broken = (devices: string[] = [], connections: string[] = []): Failures => ({ devices, connections });

type Ports = Record<number, Partial<Port>>;

/** A switch with eight plain ports, `settings` on some of them; `sw1` is called SW-1 */
const sw = (id: string, settings: Ports = {}, overrides: Partial<NetworkDevice> = {}): NetworkDevice =>
  switchWith(
    id,
    Array.from({ length: 8 }, (_, i) => port(i + 1, settings[i + 1])),
    { label: id.toUpperCase().replace(/(\d)/, '-$1'), ...overrides }
  );

/** A switch with spanning tree turned off */
const off = (id: string, settings: Ports = {}): NetworkDevice => sw(id, settings, { stp: { enabled: false } });

/** PC-1 is 10.0.0.1 */
const pc = (at: number, gateway = '', overrides: Partial<NetworkDevice> = {}): NetworkDevice =>
  host(`pc${at}`, `10.0.0.${at}`, gateway, { label: `PC-${at}`, ...overrides });

/** Cable between two ports */
const wire = (a: string, portA: number, b: string, portB: number, id?: string): NetworkConnection =>
  link(a, b, { sourcePort: portA, targetPort: portB, ...(id ? { id } : {}) });

/** Cable from the NIC of an end device to a port */
const cable = (hostId: string, otherId: string, portId: number): NetworkConnection =>
  link(hostId, otherId, { sourceNic: 'nic-1', targetPort: portId });

const trunk = (...vlans: number[]): Partial<Port> => ({ portType: 'trunk', vlan: vlans });
const access = (vlan: number): Partial<Port> => ({ portType: 'access', vlan });

const ringCables = [
  cable('pc1', 'sw1', 5),
  cable('pc2', 'sw2', 5),
  cable('pc3', 'sw3', 5),
  wire('sw1', 1, 'sw2', 1, 'a'),
  wire('sw1', 2, 'sw3', 1, 'b'),
  wire('sw2', 2, 'sw3', 2, 'c'),
];

function ring(one: Ports = {}, two: Ports = {}, three: Ports = {}): Topology {
  return topo([pc(1), pc(2), pc(3), sw('sw1', one), sw('sw2', two), sw('sw3', three)], [...ringCables]);
}

/** `PC-1 > SW-1 > PC-2` */
const way = (result: TraceResult) => result.hops.map(hop => hop.label).join(' > ');
const links = (result: TraceResult) => result.hops.slice(1).map(hop => hop.viaConnectionId);

const OPENED =
  'was blocked by spanning tree and is now open: on a real network this takes ' +
  'less than a second with RSTP, 30 to 50 seconds with classic STP';

describe('the way a packet takes', () => {
  it('follows the tree, not the shortest way, in both directions', () => {
    const there = traceRoute('pc2', 'pc3', ring());
    expect(there.verdict).toBe('success');
    expect(way(there)).toBe('PC-2 > SW-2 > SW-1 > SW-3 > PC-3');
    expect(way(traceRoute('pc3', 'pc2', ring()))).toBe('PC-3 > SW-3 > SW-1 > SW-2 > PC-2');
    expect(way(traceRoute('pc1', 'pc3', ring()))).toBe('PC-1 > SW-1 > SW-3 > PC-3');
    // nothing is said about it: there is nothing to say
    expect(there.notes).toEqual([]);
    expect(there.hops.every(hop => hop.note === undefined)).toBe(true);
  });

  it('with two cables between two switches, takes the one that is open, whichever is drawn first', () => {
    const drawing = topo(
      [pc(1), pc(2), sw('sw1'), sw('sw2')],
      [cable('pc1', 'sw1', 5), cable('pc2', 'sw2', 5), wire('sw1', 4, 'sw2', 1, 'four'), wire('sw1', 3, 'sw2', 2, 'three')]
    );
    expect(links(traceRoute('pc1', 'pc2', drawing))).toEqual(['pc1--sw1', 'three', 'pc2--sw2']);
    expect(links(traceRoute('pc2', 'pc1', drawing))).toEqual(['pc2--sw2', 'three', 'pc1--sw1']);
  });

  it('a switch does not send its own traffic out of a blocked port, nor take any in by one', () => {
    const drawing = ring();
    drawing.devices[4].ip = '10.0.0.12';
    drawing.devices[5].ip = '10.0.0.13';
    expect(way(traceRoute('sw3', 'sw2', drawing))).toBe('SW-3 > SW-1 > SW-2');
    expect(way(traceRoute('sw2', 'sw3', drawing))).toBe('SW-2 > SW-1 > SW-3');
    expect(way(traceRoute('pc2', 'sw3', drawing))).toBe('PC-2 > SW-2 > SW-1 > SW-3');
  });

  it('nothing goes over a blocked cable to a hub either', () => {
    const hub = device({ id: 'hub', label: 'HUB', type: 'Hub', ports: [1, 2, 3].map(n => port(n)) });
    const drawing = topo(
      [pc(1), pc(2), sw('sw1'), hub],
      [cable('pc1', 'sw1', 5), cable('pc2', 'hub', 3), wire('sw1', 7, 'hub', 1, 'seven'), wire('sw1', 2, 'hub', 2, 'two')]
    );
    expect(links(traceRoute('pc1', 'pc2', drawing))).toEqual(['pc1--sw1', 'two', 'pc2--hub']);
    expect(links(traceRoute('pc2', 'pc1', drawing))).toEqual(['pc2--hub', 'two', 'pc1--sw1']);
  });

  it('a port that is off moves the tree: the packet goes the other way, with no note (nothing failed)', () => {
    const result = traceRoute('pc2', 'pc1', ring({ 1: { enabled: false } }));
    expect(way(result)).toBe('PC-2 > SW-2 > SW-3 > SW-1 > PC-1');
    expect(result.notes).toEqual([]);
  });

  it('a loop through a router without addresses is none of its business: the shortest way, as before', () => {
    const router = device({ id: 'sw3', label: 'R', type: 'Router', ports: [1, 2, 5].map(n => port(n)) });
    const drawing = topo([pc(1), pc(2), pc(3), sw('sw1'), sw('sw2'), router], ringCables);
    expect(way(traceRoute('pc2', 'pc1', drawing))).toBe('PC-2 > SW-2 > SW-1 > PC-1');
    expect(way(traceRoute('pc2', 'pc3', drawing))).toBe('PC-2 > SW-2 > R > PC-3');
  });

  it('a broadcast is heard by everybody once, over the tree', () => {
    const drawing = ring();
    const { listeners } = broadcastReach(drawing, drawing.devices[0]);
    expect(listeners.map(({ device: { label } }) => label)).toEqual(['PC-2', 'PC-3']);
  });

  it('what is handed to a router by a device that cannot decide goes to the closest over the tree', () => {
    // Five switches in a ring, SW-1 the root, the cable between SW-3 and SW-5
    // blocked: PC is on SW-5, RA is one switch away over the blocked cable and
    // RB two over the open ones
    const router = (id: string, label: string, outside: string, inside: string) =>
      device({
        id,
        label,
        type: 'Router',
        ports: [
          port(1, { ip: outside, subnet: '255.255.255.0' }),
          port(2, { ip: inside, subnet: '255.255.255.0' }),
        ],
      });
    const drawing = topo(
      [
        device({ id: 'cloud', label: 'Carrier', type: 'Cloud', ip: '203.0.113.9', nics: [nic({ ip: '203.0.113.9' })] }),
        sw('out', {}, { label: 'OUT' }),
        router('ra', 'RA', '203.0.113.1', '198.51.100.1'),
        router('rb', 'RB', '203.0.113.2', '198.51.100.2'),
        ...['sw1', 'sw2', 'sw3', 'sw4', 'sw5'].map(id => sw(id)),
        host('pc', '198.51.100.10', '198.51.100.2', { label: 'PC' }),
      ],
      [
        link('cloud', 'out', { sourceNic: 'nic-1', targetPort: 1 }),
        wire('ra', 1, 'out', 2, 'ra-out'),
        wire('rb', 1, 'out', 3, 'rb-out'),
        wire('ra', 2, 'sw3', 5, 'ra-in'),
        wire('rb', 2, 'sw1', 5, 'rb-in'),
        wire('sw1', 1, 'sw2', 1, 'a'),
        wire('sw2', 2, 'sw3', 1, 'b'),
        wire('sw3', 2, 'sw5', 2, 'c'),
        wire('sw1', 2, 'sw4', 1, 'd'),
        wire('sw4', 2, 'sw5', 1, 'e'),
        cable('pc', 'sw5', 5),
      ]
    );
    const result = traceRoute('cloud', 'pc', drawing);
    expect(result.verdict).toBe('success');
    expect(way(result)).toBe('Carrier > OUT > RB > SW-1 > SW-4 > SW-5 > PC');
  });
});

describe('the reason a packet does not arrive', () => {
  it('is never a blocked port it has nothing to do with: a port that is off', () => {
    const drawing = ring({}, {}, { 5: { enabled: false } });
    const result = traceRoute('pc2', 'pc3', drawing);
    expect(result.failureReason).toBe('port 5 on SW-3 is disabled');
    expect(way(result)).toBe('PC-2 > SW-2 > SW-1 > SW-3');
  });

  it('is what dropped it on the way it was taking, not on the way that is blocked', () => {
    // VLAN 10 leaves SW-2 neither by `a` (where it was going) nor by the blocked `c`.
    // The cable to PC-9 comes first in the drawing, and drops VLAN 10 too
    const drawing = ring(
      { 1: trunk(20), 5: access(10) },
      { 1: trunk(20), 2: trunk(20), 5: access(10), 6: access(99) },
      { 1: trunk(20), 2: trunk(20), 5: access(10) }
    );
    drawing.devices.push(pc(9));
    drawing.connections.unshift(cable('pc9', 'sw2', 6));
    const result = traceRoute('pc2', 'pc3', drawing);
    expect(result.failureReason).toBe(
      'VLAN 10 does not leave through port 1 on SW-2: it is a trunk carrying VLANs [20]'
    );
    expect(way(result)).toBe('PC-2 > SW-2');
  });

  it('is nothing about a blocked port when nobody has the gateway', () => {
    // SRV is behind PC-3, which does not route
    const drawing = ring();
    drawing.devices[1] = pc(2, '10.0.0.254');
    drawing.devices[2] = host('pc3', '10.0.0.3', '', {
      label: 'PC-3',
      nics: [nic({ ip: '10.0.0.3' }), nic({ id: 'nic-2', name: 'eth1', ip: '' })],
    });
    drawing.devices.push(host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' }));
    drawing.connections.push(link('pc3', 'srv', { sourceNic: 'nic-2', targetNic: 'nic-1' }));
    expect(traceRoute('pc2', 'srv', drawing).failureReason).toBe(
      'PC-2 uses gateway 10.0.0.254: no device has that address on its network'
    );
  });

  it('is on the open one of two cables between the same switches, also when the blocked one is drawn first', () => {
    const ports: Ports = { 3: trunk(10), 4: trunk(10), 5: access(20) };
    const drawing = topo(
      [pc(1), pc(2), sw('sw1', ports), sw('sw2', ports)],
      [cable('pc1', 'sw1', 5), cable('pc2', 'sw2', 5), wire('sw1', 4, 'sw2', 4, 'four'), wire('sw1', 3, 'sw2', 3, 'three')]
    );
    expect(traceRoute('pc1', 'pc2', drawing).failureReason).toBe(
      'VLAN 20 does not leave through port 3 on SW-1: it is a trunk carrying VLANs [10]'
    );
  });

  it('is a cable that is cut, with no way left round: the shortest, now that none is blocked', () => {
    const result = traceRoute('pc2', 'pc3', withFailures(ring(), broken([], ['a', 'c'])));
    expect(result.failureReason).toBe('link SW-2–SW-3 is down');
    expect(traceRoute('pc2', 'pc1', withFailures(ring(), broken([], ['a', 'c']))).failureReason).toBe(
      'link SW-2–SW-1 is down'
    );
    expect(result.notes).toEqual([]);
  });

  it('is who sits in the way: an end device, a router', () => {
    const drawing = ring();
    drawing.devices[2] = host('pc3', '10.0.0.3', '', {
      label: 'PC-3',
      nics: [nic({ ip: '10.0.0.3' }), nic({ id: 'nic-2', name: 'eth1', ip: '' })],
    });
    drawing.devices.push(pc(4));
    drawing.connections.push(link('pc3', 'pc4', { sourceNic: 'nic-2', targetNic: 'nic-1' }));
    const result = traceRoute('pc2', 'pc4', drawing);
    expect(result.failureReason).toBe('PC-3 is an end device: it does not forward traffic for others');
    expect(way(result)).toBe('PC-2 > SW-2 > SW-1 > SW-3 > PC-3');
  });
});

describe('a VLAN that spanning tree cuts off', () => {
  /** VLAN 20 is carried by `a` and `c`, not by `b`: PC-2 and PC-3 are in it, and `c` is blocked */
  const cutOff = () =>
    ring(
      { 1: trunk(10, 20), 2: trunk(10), 5: access(20) },
      { 1: trunk(10, 20), 2: trunk(10, 20), 5: access(20) },
      { 1: trunk(10), 2: trunk(10, 20), 5: access(20) }
    );
  const REASON =
    'VLAN 20 does not get through: port 2 on SW-3, on the only way that carries it, is blocked by spanning tree';

  it('says so, and names the port that is blocked: the frame stops there, from either side', () => {
    const there = traceRoute('pc2', 'pc3', cutOff());
    expect(there.verdict).toBe('blocked');
    expect(there.failureReason).toBe(REASON);
    expect(way(there)).toBe('PC-2 > SW-2 > SW-3');
    expect(there.hops.map(hop => hop.status)).toEqual(['forwarded', 'forwarded', 'blocked']);
    expect(links(there)).toEqual(['pc2--sw2', 'c']);

    const back = traceRoute('pc3', 'pc2', cutOff());
    expect(back.failureReason).toBe(REASON);
    expect(way(back)).toBe('PC-3 > SW-3');
    // and from farther away
    expect(way(traceRoute('pc1', 'pc3', cutOff()))).toBe('PC-1 > SW-1 > SW-2 > SW-3');
    expect(traceRoute('pc1', 'pc3', cutOff()).failureReason).toBe(REASON);
  });

  it('is not cut off any more when the blocked port opens', () => {
    const result = traceRoute('pc2', 'pc3', withFailures(cutOff(), broken([], ['b'])));
    expect(result.verdict).toBe('success');
    expect(way(result)).toBe('PC-2 > SW-2 > SW-3 > PC-3');
    expect(result.notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
  });

  it('when nothing would carry it anyway, the reason is what drops it', () => {
    const drawing = cutOff();
    drawing.devices[5] = sw('sw3', { 1: trunk(10), 2: trunk(10), 5: access(20) });
    expect(traceRoute('pc2', 'pc3', drawing).failureReason).toBe(
      'VLAN 20 does not leave through port 2 on SW-1: it is a trunk carrying VLANs [10]'
    );
    // and so it is when the destination has no port to get out of
    const closed = cutOff();
    closed.devices[5] = sw('sw3', { 1: trunk(10), 2: trunk(10, 20), 5: { ...access(20), enabled: false } });
    expect(traceRoute('pc2', 'pc3', closed).failureReason).not.toContain('spanning tree');
  });

  it('a port that is not one: the way it looks', () => {
    // Switches with a list of VLANs of their own and none on their ports: SW-1 does not carry VLAN 20
    const drawing = (vlans: number[]) => {
      const { devices } = ring();
      devices[0] = pc(1);
      devices[1] = pc(2, '', { vlan: vlans });
      devices[3] = sw('sw1', {}, { vlan: [10] });
      devices[4] = sw('sw2', {}, { vlan: [10, 20, 30] });
      devices[5] = sw('sw3', {}, { vlan: [10, 20, 30] });
      return topo(devices, [...ringCables.slice(0, 5), link('sw2', 'sw3', { id: 'c', sourcePort: 2 })]);
    };
    expect(traceRoute('pc2', 'pc3', drawing([20])).failureReason).toBe(
      'VLAN 20 does not get through: the port of SW-3 towards SW-2, on the only way that carries it, ' +
        'is blocked by spanning tree'
    );
    // the device declares two VLANs: which one it is in cannot be told
    expect(traceRoute('pc2', 'pc3', drawing([20, 30])).failureReason).toBe(
      'the traffic does not get through: the port of SW-3 towards SW-2, on the only way that carries it, ' +
        'is blocked by spanning tree'
    );
  });

  it('goes for a gateway too, also where somebody else could be taken for it', () => {
    const r = device({
      id: 'pc3',
      label: 'R',
      type: 'Router',
      ports: [port(1, { ip: '10.0.0.254' }), port(2, { ip: '10.0.9.1' })],
    });
    const drawing = cutOff();
    drawing.devices[1] = pc(2, '10.0.0.254');
    drawing.devices[2] = r;
    drawing.devices.push(host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' }));
    drawing.connections = [
      ...ringCables.filter(c => c.id !== 'pc3--sw3'),
      wire('pc3', 1, 'sw3', 5, 'r'),
      link('srv', 'pc3', { id: 's', sourceNic: 'nic-1', targetPort: 2 }),
    ];
    expect(traceRoute('pc2', 'srv', drawing).failureReason).toBe(REASON);

    // a router without addresses on SW-2 would be accepted for a gateway nobody has: this one somebody has
    drawing.devices.push(device({ id: 'x', label: 'X', type: 'Router', ports: [port(1)] }));
    drawing.devices[4] = sw('sw2', { 1: trunk(10, 20), 2: trunk(10, 20), 5: access(20), 6: access(20) });
    drawing.connections = [...drawing.connections, wire('x', 1, 'sw2', 6, 'x')];
    expect(traceRoute('pc2', 'srv', drawing).failureReason).toBe(REASON);
  });

  it('goes for a router that would be taken for the gateway, and is kept off', () => {
    // Nobody has the gateway of PC-2; X, beyond the blocked port, routes without addresses
    const x = (id: string) =>
      device({ id, label: 'X', type: 'Router', ports: [port(1), port(2)] });
    const beyond = (drawing: Topology): Topology => {
      const devices = [...drawing.devices];
      devices[1] = pc(2, '10.0.0.254');
      devices[2] = x('pc3');
      return topo(
        [...devices, host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' })],
        [
          ...ringCables.filter(c => c.id !== 'pc3--sw3'),
          wire('pc3', 1, 'sw3', 5, 'x'),
          link('srv', 'pc3', { id: 's', sourceNic: 'nic-1', targetPort: 2 }),
        ]
      );
    };
    const kept = traceRoute('pc2', 'srv', beyond(cutOff()));
    expect(kept.verdict).toBe('blocked');
    expect(kept.failureReason).toBe(REASON);

    // and when the tree does get there, it is taken, though the shortest way to it is the blocked one
    const taken = traceRoute('pc2', 'srv', beyond(ring()));
    expect(taken.verdict).toBe('success');
    expect(way(taken)).toBe('PC-2 > SW-2 > SW-1 > SW-3 > X > SRV');
    expect(taken.notes).toEqual(['X has no interface addresses: gateway and routing not verified']);
  });

  it('what a device that cannot decide forwards is not handed to a router in place of who is cut off', () => {
    // PC-4 goes out through T, which has no interface addresses; PC-3 is on the side of T and cut off.
    // R, on that side too, has a port in its network
    const drawing = cutOff();
    drawing.devices[1] = device({ id: 'pc2', label: 'T', type: 'Router', ip: '10.0.9.254', ports: [port(1), port(2)] });
    drawing.devices.push(
      host('pc4', '10.0.9.4', '10.0.9.254', { label: 'PC-4' }),
      device({ id: 'r', label: 'R', type: 'Router', ports: [port(1, { ip: '10.0.0.254', subnet: '255.255.255.0' })] })
    );
    drawing.devices[4] = sw('sw2', { 1: trunk(10, 20), 2: trunk(10, 20), 5: access(20), 6: access(20) });
    drawing.connections = [
      ...ringCables.filter(c => c.id !== 'pc2--sw2'),
      wire('pc2', 1, 'sw2', 5, 't'),
      cable('pc4', 'pc2', 2),
      wire('r', 1, 'sw2', 6, 'r'),
    ];
    const result = traceRoute('pc4', 'pc3', drawing);
    expect(result.failureReason).toBe(REASON);
    expect(way(result)).toBe('PC-4 > T > SW-2 > SW-3');
  });

  it('is told without the note about opened ports while the port is still blocked, whatever else a failure opened', () => {
    // a second ring, beyond SW-1, where a cable is cut
    const drawing = cutOff();
    drawing.devices.push(sw('sw4'), sw('sw5'));
    drawing.connections = [
      ...drawing.connections,
      wire('sw1', 6, 'sw4', 1, 'd'),
      wire('sw1', 7, 'sw5', 1, 'e'),
      wire('sw4', 2, 'sw5', 2, 'f'),
    ];
    const result = traceRoute('pc2', 'pc3', withFailures(drawing, broken([], ['d'])));
    expect(result.failureReason).toBe(REASON);
    expect(result.notes).toEqual([]);
  });

  it('a request from a device that cannot decide is not handed to a router in its place', () => {
    // T lets frames through and cannot route: PC-3 is on its side, and cut off; R is not where it is
    const drawing = cutOff();
    drawing.devices[1] = device({ id: 'pc2', label: 'T', type: 'Router', ip: '10.0.0.2', ports: [port(1)] });
    drawing.devices.push(device({ id: 'r', label: 'R', type: 'Router', ports: [port(1, { ip: '10.0.0.254' })] }));
    drawing.devices[4] = sw('sw2', { 1: trunk(10, 20), 2: trunk(10, 20), 5: access(20), 6: access(20) });
    drawing.connections = [
      ...ringCables.filter(c => c.id !== 'pc2--sw2'),
      wire('pc2', 1, 'sw2', 5, 't'),
      wire('r', 1, 'sw2', 6, 'r'),
    ];
    const result = traceRoute('pc2', 'pc3', drawing);
    expect(result.failureReason).toBe(REASON);
    expect(way(result)).toBe('T > SW-2 > SW-3');
  });

  it('goes for DHCP: a card whose request does not get to the server has no address, and says why', () => {
    const drawing = cutOff();
    drawing.devices[1] = device({ id: 'pc2', label: 'PC-2', nics: [nic({ dhcp: true, subnet: '' })] });
    drawing.devices[2] = host('pc3', '10.0.0.3', '', {
      label: 'Srv',
      type: 'Server',
      nics: [nic({ ip: '10.0.0.3', dhcpServer: { start: '10.0.0.100', end: '10.0.0.110' } })],
    });
    expect(resolveDhcp(drawing).unserved).toEqual([
      {
        deviceId: 'pc2',
        nicId: 'nic-1',
        cause: 'held-back',
        reason: REASON,
        heldBack: {
          by: 'spanning-tree',
          device: 'SW-3',
          iface: expect.objectContaining({ kind: 'port', key: 'port:2' }),
          vlan: 20,
        },
      },
    ]);
    expect(traceRoute('pc2', 'pc1', drawing).failureReason).toBe(`PC-2 has no address: ${REASON}`);
    // the leases are those of the drawing with nothing broken, whatever opens the port
    expect(traceRoute('pc2', 'pc1', withFailures(drawing, broken([], ['b']))).verdict).toBe('error');
    // with no server anywhere, the words are the old ones
    const none = cutOff();
    none.devices[1] = drawing.devices[1];
    expect(resolveDhcp(none).unserved[0]).toMatchObject({
      cause: 'no-server',
      reason: 'no DHCP server answers on its network',
    });
    // a blocked end on a cable attached to no port is named by the device at the other end
    const loose = { ...drawing, connections: drawing.connections.map(c => (c.id === 'c' ? { ...c, targetPort: undefined } : c)) };
    expect(resolveDhcp(loose).unserved[0].heldBack).toEqual({
      by: 'spanning-tree',
      device: 'SW-3',
      towards: 'SW-2',
      vlan: 20,
    });
  });

  it('and where it is not cut off, the request gets there over the tree', () => {
    const drawing = ring();
    drawing.devices[1] = device({ id: 'pc2', label: 'PC-2', nics: [nic({ dhcp: true, subnet: '' })] });
    drawing.devices[2] = host('pc3', '10.0.0.3', '', {
      type: 'Server',
      nics: [nic({ ip: '10.0.0.3', dhcpServer: { start: '10.0.0.100', end: '10.0.0.110' } })],
    });
    expect(resolveDhcp(drawing).leases.map(lease => lease.ip)).toEqual(['10.0.0.100']);
  });
});

describe('a port that the failures opened', () => {
  it('is said once on the trace that crosses it, with the time a real network takes', () => {
    const result = traceRoute('pc2', 'pc3', withFailures(ring(), broken([], ['a'])));
    expect(result.verdict).toBe('success');
    expect(way(result)).toBe('PC-2 > SW-2 > SW-3 > PC-3');
    expect(result.notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
    expect(result.hops.every(hop => hop.note === undefined)).toBe(true);
    // whichever way it is crossed, whichever failure opened it
    expect(traceRoute('pc3', 'pc2', withFailures(ring(), broken(['sw1']))).notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
    expect(traceRoute('pc2', 'pc1', withFailures(ring(), broken([], ['a']))).notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
  });

  it('is not said on a trace that does not cross it', () => {
    expect(traceRoute('pc1', 'pc3', withFailures(ring(), broken([], ['a']))).notes).toEqual([]);
  });

  it('is not said when the cable that breaks is the blocked one, or the failure opens nothing', () => {
    expect(traceRoute('pc2', 'pc3', withFailures(ring(), broken([], ['c'])))).toEqual(traceRoute('pc2', 'pc3', ring()));
    expect(traceRoute('pc2', 'pc3', withFailures(ring(), broken(['pc1'])))).toEqual(traceRoute('pc2', 'pc3', ring()));
  });

  it('is not said without failures, whatever is blocked or open', () => {
    for (const from of ['pc1', 'pc2', 'pc3']) {
      for (const to of ['pc1', 'pc2', 'pc3']) {
        expect(traceRoute(from, to, ring()).notes).toEqual([]);
        expect(traceRoute(from, to, withFailures(ring(), undefined)).notes).toEqual([]);
      }
    }
  });

  it('is said once when the way crosses two of them', () => {
    // a second ring SW-3, SW-4, SW-5 beyond the first
    const drawing = topo(
      [...ring().devices, sw('sw4'), sw('sw5'), pc(5)],
      [...ringCables, wire('sw3', 3, 'sw4', 1, 'd'), wire('sw3', 4, 'sw5', 1, 'e'), wire('sw4', 2, 'sw5', 2, 'f'), cable('pc5', 'sw5', 5)]
    );
    const result = traceRoute('pc2', 'pc5', withFailures(drawing, broken([], ['a', 'e'])));
    expect(way(result)).toBe('PC-2 > SW-2 > SW-3 > SW-4 > SW-5 > PC-5');
    expect(result.notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
  });

  it('is said of each leg of an exchange, and on one that is dropped further on', () => {
    const cutA = withFailures(ring(), broken([], ['a']));
    expect(planAndEvaluateFlow('ping', 'pc2', 'pc3', cutA).notes).toEqual([
      `request: port 2 on SW-3 ${OPENED}`,
      `reply: port 2 on SW-3 ${OPENED}`,
    ]);
    const closed = withFailures(ring({}, {}, { 5: { enabled: false } }), broken([], ['a']));
    const result = traceRoute('pc2', 'pc3', closed);
    expect(result.verdict).toBe('blocked');
    expect(result.notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
  });

  it('is said of a router on the way as well: the step that crosses it', () => {
    const drawing = ring();
    drawing.devices[2] = device({
      id: 'pc3',
      label: 'R',
      type: 'Router',
      ports: [port(1, { ip: '10.0.0.254' }), port(2, { ip: '10.0.9.1' })],
    });
    drawing.devices[1] = pc(2, '10.0.0.254');
    drawing.devices.push(host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' }));
    drawing.connections = [
      ...ringCables.filter(c => c.id !== 'pc3--sw3'),
      wire('pc3', 1, 'sw3', 5, 'r'),
      link('srv', 'pc3', { id: 's', sourceNic: 'nic-1', targetPort: 2 }),
    ];
    const result = traceRoute('pc2', 'srv', withFailures(drawing, broken([], ['a'])));
    expect(way(result)).toBe('PC-2 > SW-2 > SW-3 > R > SRV');
    expect(result.notes).toEqual([`port 2 on SW-3 ${OPENED}`]);
  });
});

describe('the impact of a failure', () => {
  const pairs = (flows: Array<{ sourceId: string; targetId: string }>) =>
    flows.map(flow => `${flow.sourceId}>${flow.targetId}`).sort();

  it('of a blocked cable: nobody notices', () => {
    const report = assessImpact(ring(), broken([], ['c']), { flow: 'ping' });
    expect([report.working, report.broken, report.rerouted, report.unchanged]).toEqual([6, [], [], 6]);
  });

  it('of a cable of the tree: what went over it goes over the port that opens', () => {
    const report = assessImpact(ring(), broken([], ['a']), { flow: 'ping' });
    expect(report.broken).toEqual([]);
    expect(pairs(report.rerouted)).toEqual(['pc1>pc2', 'pc2>pc1', 'pc2>pc3', 'pc3>pc2']);
    expect(report.unchanged).toBe(2);
  });

  it('of the root: the two others find each other directly', () => {
    const report = assessImpact(ring(), broken(['sw1']), { flow: 'ping' });
    expect(pairs(report.broken)).toEqual(['pc1>pc2', 'pc1>pc3', 'pc2>pc1', 'pc3>pc1']);
    expect(pairs(report.rerouted)).toEqual(['pc2>pc3', 'pc3>pc2']);
  });
});

describe('a broadcast storm', () => {
  const twoCables = [wire('sw1', 1, 'sw2', 1, 'a'), wire('sw1', 2, 'sw2', 2, 'b')];
  /** PC-1 ─ SW-1 ══ SW-2 ─ PC-2, spanning tree off on both */
  const loop = (one: Ports = {}, two: Ports = {}) =>
    topo([pc(1), pc(2), off('sw1', one), off('sw2', two)], [cable('pc1', 'sw1', 5), cable('pc2', 'sw2', 5), ...twoCables]);
  const REASON = 'loop without spanning tree: broadcast storm on SW-1, SW-2';

  it('is the reason nothing gets through, at the first switch', () => {
    const result = traceRoute('pc1', 'pc2', loop());
    expect(result.verdict).toBe('blocked');
    expect(result.failureReason).toBe(REASON);
    expect(result.hops.map(hop => [hop.label, hop.status, hop.note])).toEqual([
      ['PC-1', 'forwarded', undefined],
      ['SW-1', 'blocked', REASON],
    ]);
  });

  it('stops two devices on the same switch too, and what is for a switch itself', () => {
    const drawing = loop();
    drawing.devices.push(pc(3));
    drawing.connections.push(cable('pc3', 'sw1', 6));
    drawing.devices[2].ip = '10.0.0.11';
    expect(traceRoute('pc1', 'pc3', drawing).failureReason).toBe(REASON);
    expect(traceRoute('pc1', 'sw1', drawing).failureReason).toBe(REASON);
  });

  it('stops what a switch sends of its own, at the switch', () => {
    const drawing = loop();
    drawing.devices[2].ip = '10.0.0.11';
    const result = traceRoute('sw1', 'pc1', drawing);
    expect(result.failureReason).toBe(REASON);
    expect(result.hops.map(hop => [hop.label, hop.status])).toEqual([['SW-1', 'blocked']]);
  });

  it('is over with one of the two cables cut, or with spanning tree on at one end', () => {
    expect(traceRoute('pc1', 'pc2', withFailures(loop(), broken([], ['b']))).verdict).toBe('success');
    const drawing = loop();
    drawing.devices[3] = sw('sw2');
    const result = traceRoute('pc1', 'pc2', drawing);
    expect(result.verdict).toBe('success');
    expect(links(result)).toEqual(['pc1--sw1', 'a', 'pc2--sw2']);
  });

  it('is in its VLANs only: the others go on', () => {
    const ports = (vlan: number): Ports => ({ 1: trunk(10, 20), 2: trunk(10), 5: access(vlan) });
    const inTen = traceRoute('pc1', 'pc2', loop(ports(10), ports(10)));
    expect(inTen.failureReason).toBe('loop without spanning tree: broadcast storm in VLAN 10 on SW-1, SW-2');
    expect(traceRoute('pc1', 'pc2', loop(ports(20), ports(20))).verdict).toBe('success');
    // what is wrong in another VLAN is told as ever
    const drawing = loop({ ...ports(20), 6: { ...access(20), enabled: false } }, ports(10));
    drawing.devices.push(pc(3));
    drawing.connections.push(cable('pc3', 'sw1', 6));
    expect(traceRoute('pc1', 'pc3', drawing).failureReason).toBe('port 6 on SW-1 is disabled');
  });

  it('a frame in two VLANs goes on in the one without a storm', () => {
    const ports: Ports = { 1: trunk(10, 20), 2: trunk(10), 5: { portType: 'trunk' } };
    const drawing = loop(ports, ports);
    drawing.devices[0] = pc(1, '', { vlan: [10, 20] });
    drawing.devices[1] = pc(2, '', { vlan: [10, 20] });
    const result = traceRoute('pc1', 'pc2', drawing);
    expect(result.verdict).toBe('success');
    expect(result.hops[1].note).toBe('VLAN 20');
  });

  it('is the reason for a gateway that does not answer, and for an address nobody can be asked for', () => {
    const drawing = loop();
    drawing.devices[0] = pc(1, '10.0.0.254');
    drawing.devices.push(
      device({
        id: 'r',
        label: 'R',
        type: 'Router',
        ports: [port(1, { ip: '10.0.0.254' }), port(2, { ip: '10.0.9.1' })],
      }),
      host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' })
    );
    drawing.connections.push(
      wire('r', 1, 'sw2', 6, 'r'),
      link('srv', 'r', { id: 's', sourceNic: 'nic-1', targetPort: 2 })
    );
    expect(traceRoute('pc1', 'srv', drawing).failureReason).toBe(REASON);
    // the reply of what got to it from elsewhere is stopped where it enters
    expect(traceRoute('srv', 'pc1', drawing).failureReason).toBe(REASON);
    expect(way(traceRoute('srv', 'pc1', drawing))).toBe('SRV > R > SW-2');
    // nobody has this gateway: the request is stopped before that can be known
    drawing.devices[0] = pc(1, '10.0.0.77');
    expect(traceRoute('pc1', 'srv', drawing).failureReason).toBe(REASON);
  });

  it('is the reason also when something else is wrong on another cable of the sender, and nobody has the address', () => {
    const drawing = loop();
    drawing.devices[0] = device({ id: 'pc1', label: 'PC-1', type: 'PC', ip: '10.0.0.1', subnet: '255.255.255.0', gateway: '10.0.0.77' });
    drawing.devices.push(sw('sw9', { 5: { enabled: false } }), host('srv', '10.0.9.9', '10.0.9.1', { label: 'SRV' }));
    drawing.connections = [
      link('pc1', 'sw9', { targetPort: 5 }),
      link('pc1', 'sw1', { targetPort: 5 }),
      ...drawing.connections.slice(1),
      cable('srv', 'sw2', 6),
    ];
    expect(traceRoute('pc1', 'srv', drawing).failureReason).toBe(REASON);
  });

  it('is the reason beyond the loop, at the switch it gets to, which takes part itself', () => {
    const drawing = loop();
    drawing.devices.push(sw('sw3'), pc(3), pc(4));
    drawing.connections.push(wire('sw2', 4, 'sw3', 1, 'd'), cable('pc3', 'sw3', 5), cable('pc4', 'sw3', 6));
    const result = traceRoute('pc3', 'pc4', drawing);
    expect(result.failureReason).toBe(REASON);
    expect(way(result)).toBe('PC-3 > SW-3');
  });

  it('is the reason also where the way there is not the shortest on the drawing', () => {
    // From SW-3 towards the loop only (a trunk into access ports): the storm does not come back to
    // SW-3. The shortest way to PC-2 on the drawing is the cable `s`, which does not carry VLAN 10
    const drawing = topo(
      [
        pc(1),
        pc(2),
        sw('sw3', { 1: trunk(10), 2: trunk(20), 5: access(10) }),
        off('sw1', { 1: access(10), 2: access(10), 4: access(10) }),
        off('sw2', { 1: access(10), 2: access(10), 5: access(10) }),
        sw('sw4', { 1: trunk(20), 2: access(10) }),
        sw('sw5', { 1: access(10), 2: access(10), 5: access(10) }),
      ],
      [
        cable('pc1', 'sw3', 5),
        wire('sw3', 2, 'sw5', 1, 's'),
        wire('sw3', 1, 'sw1', 4, 'd'),
        ...twoCables,
        wire('sw2', 5, 'sw5', 2, 'e'),
        cable('pc2', 'sw5', 5),
      ]
    );
    // (spanning tree sees SW-3 and SW-5 on two segments: let it block neither of the two ways)
    drawing.devices[2].stp = { enabled: false };
    drawing.devices[6].stp = { enabled: false };
    const result = traceRoute('pc1', 'pc2', drawing);
    expect(result.failureReason).toBe('loop without spanning tree: broadcast storm in VLAN 10 on SW-1, SW-2');
    expect(way(result)).toBe('PC-1 > SW-3 > SW-1');
  });

  it('is the reason a card on DHCP has no address', () => {
    const drawing = loop();
    drawing.devices[0] = device({ id: 'pc1', label: 'PC-1', nics: [nic({ dhcp: true, subnet: '' })] });
    drawing.devices[1] = host('pc2', '10.0.0.2', '', {
      label: 'Srv',
      type: 'Server',
      nics: [nic({ ip: '10.0.0.2', dhcpServer: { start: '10.0.0.100', end: '10.0.0.110' } })],
    });
    expect(resolveDhcp(drawing).unserved).toEqual([
      {
        deviceId: 'pc1',
        nicId: 'nic-1',
        cause: 'held-back',
        reason: REASON,
        heldBack: { by: 'storm', devices: ['SW-1', 'SW-2'] },
      },
    ]);
    expect(traceRoute('pc1', 'pc2', drawing).failureReason).toBe(`PC-1 has no address: ${REASON}`);
  });

  it('a storm somewhere else is nobody else\'s reason', () => {
    const drawing = loop();
    drawing.devices.push(pc(3), pc(4), sw('sw3', { 6: { enabled: false } }));
    drawing.connections.push(cable('pc3', 'sw3', 5), cable('pc4', 'sw3', 6));
    expect(traceRoute('pc3', 'pc4', drawing).failureReason).toBe('port 6 on SW-3 is disabled');
  });

  it('breaks what it stops: with the loop cut the exchanges work, and that is not a failure', () => {
    const report = assessImpact(loop(), broken([], ['a']), { flow: 'ping' });
    // (with nothing broken nothing works: there is nothing to break)
    expect([report.working, report.broken, report.rerouted]).toEqual([0, [], []]);
  });
});
