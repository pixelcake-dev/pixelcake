/**
 * Spanning tree: who is the root, which port has which role, which ends are
 * blocked; and whatever the drawing, the promises it keeps. The loops that
 * nobody breaks are in storms.test.
 */

import { describe, it, expect } from 'vitest';
import { device, host, link, nic, port, switchWith, topo } from '@/test/networkFixtures';
import type { NetworkConnection, NetworkDevice, Port } from '@/types';
import type { Failures, Topology } from './types';
import { withFailures } from './failures';
import { boundInterface } from './interfaces';
import { createMemo, withMemo } from './memo';
import { endName, isEndBlocked, openedEnds, runsSpanningTree, spanningTree, stpPortAt } from './stp';
import type { SpanningTree } from './stp';
import { forwardingRole } from './topology';
import { traceRoute } from './trace';

const broken = (devices: string[] = [], connections: string[] = []): Failures => ({ devices, connections });

/** A switch with eight plain ports, `settings` on some of them */
function sw(id: string, overrides: Partial<NetworkDevice> = {}, settings: Record<number, Partial<Port>> = {}) {
  return switchWith(
    id,
    Array.from({ length: 8 }, (_, i) => port(i + 1, settings[i + 1])),
    overrides
  );
}

/** A switch with spanning tree turned off */
const off = (id: string, settings: Record<number, Partial<Port>> = {}) =>
  sw(id, { stp: { enabled: false } }, settings);

/** Cable between two ports */
const wire = (a: string, portA: number, b: string, portB: number, id?: string): NetworkConnection =>
  link(a, b, { sourcePort: portA, targetPort: portB, ...(id ? { id } : {}) });

/** Cable from the NIC of an end device to a port */
const cable = (hostId: string, otherId: string, portId: number): NetworkConnection =>
  link(hostId, otherId, { sourceNic: 'nic-1', targetPort: portId });

/** The roles of a tree: `sw1 (root): a designated, b root` for every switch */
const roles = (tree: SpanningTree): string[] =>
  [...tree.switches.values()].map(
    entry =>
      `${entry.device.id}${entry.root === entry.device ? ' (root)' : ''}: ` +
      entry.ports.map(({ connection, role }) => `${connection.id} ${role}`).join(', ')
  );

/** The blocked ends: `cable@switch` */
const blockedEnds = (drawing: Topology, tree: SpanningTree): string[] =>
  drawing.connections.flatMap(connection =>
    (['source', 'target'] as const)
      .filter(end => isEndBlocked(tree, connection.id, end))
      .map(end => `${connection.id}@${connection[end]}`)
  );

const blockedOf = (drawing: Topology): string[] => blockedEnds(drawing, spanningTree(drawing));

/** The root of each switch */
const rootsOf = (drawing: Topology) =>
  Object.fromEntries([...spanningTree(drawing).switches.values()].map(s => [s.device.id, s.root.id]));

/** `a` sw1–sw2, `b` sw1–sw3, `c` sw2–sw3 */
const ringCables = [
  wire('sw1', 1, 'sw2', 1, 'a'),
  wire('sw1', 2, 'sw3', 1, 'b'),
  wire('sw2', 2, 'sw3', 2, 'c'),
];

/** sw1, sw2, sw3 in a ring, all ports alike */
const ring = (
  one: Partial<NetworkDevice> = {},
  two: Partial<NetworkDevice> = {},
  three: Partial<NetworkDevice> = {}
): Topology => topo([sw('sw1', one), sw('sw2', two), sw('sw3', three)], ringCables);

describe('who takes part', () => {
  it('a switch does, unless it is explicitly turned off on it', () => {
    expect(runsSpanningTree(sw('s'))).toBe(true);
    expect(runsSpanningTree(sw('s', { stp: { enabled: true, mode: 'RSTP', priority: 4096 } }))).toBe(true);
    expect(runsSpanningTree(off('s'))).toBe(false);
    expect(runsSpanningTree(sw('s', { stp: { enabled: false, priority: 4096 } }))).toBe(false);
  });

  it.each(['AccessPoint', 'Hub', 'Router', 'Firewall', 'PC', 'LoadBalancer', 'Cloud', 'Media Converter'])(
    'a device of type %s does not',
    type => {
      expect(runsSpanningTree(device({ id: 'x', type, ports: [port(1), port(2)] }))).toBe(false);
    }
  );

  it('a kind that is a switch and a router routes: it does not take part', () => {
    expect(runsSpanningTree(device({ id: 'x', type: 'Router Switch', ports: [port(1)] }))).toBe(false);
  });

  it('a drawing without switches has an empty tree, and so has an empty drawing', () => {
    const empty = { switches: new Map(), blocked: new Map(), storms: [], stormed: new Map() };
    expect(spanningTree(topo([]))).toEqual(empty);
    expect(
      spanningTree(topo([host('pc1', '10.0.0.1'), host('pc2', '10.0.0.2')], [link('pc1', 'pc2')]))
    ).toEqual(empty);
  });

  it('a switch alone is the root of itself, with no ports', () => {
    expect([...spanningTree(topo([sw('sw1')])).switches.values()]).toEqual([
      { device: sw('sw1'), priority: 32768, root: sw('sw1'), rootCost: 0, ports: [] },
    ]);
  });

  it('a switch that is down, or turned off, is not in the tree', () => {
    const drawing = topo([sw('sw1'), off('sw2'), sw('sw3')], ringCables);
    expect([...spanningTree(drawing).switches.keys()]).toEqual(['sw1', 'sw3']);
    expect([...spanningTree(withFailures(drawing, broken(['sw3']))).switches.keys()]).toEqual(['sw1']);
  });
});

describe('the root', () => {
  const priority = (value: number): Partial<NetworkDevice> => ({ stp: { enabled: true, priority: value } });

  it('is the switch with the lowest priority, 32768 when none is set', () => {
    expect(rootsOf(ring({}, {}, priority(4096)))).toEqual({ sw1: 'sw3', sw2: 'sw3', sw3: 'sw3' });
    expect(rootsOf(ring(priority(36864)))).toEqual({ sw1: 'sw2', sw2: 'sw2', sw3: 'sw2' });
    expect(rootsOf(ring({}, {}, priority(0))).sw1).toBe('sw3');
    // the mode is kept with the switch and decides nothing
    expect(rootsOf(ring({}, { stp: { enabled: true, mode: 'PVST+' } })).sw1).toBe('sw1');
  });

  it('the priority comes before the MAC', () => {
    expect(
      rootsOf(
        ring(
          { mac: '02:00:00:00:00:01' },
          { mac: '02:00:00:00:00:09', ...priority(28672) },
          { mac: '02:00:00:00:00:02' }
        )
      ).sw1
    ).toBe('sw2');
  });

  it('between equal priorities, is the one with the lowest MAC, however it is written', () => {
    const root = (one?: string, two?: string, three?: string) =>
      rootsOf(ring({ mac: one }, { mac: two }, { mac: three })).sw1;
    expect(root('02:00:00:00:00:03', '02:00:00:00:00:02', '02:00:00:00:00:01')).toBe('sw3');
    // case and separators do not count: …0a before …0B and …0c
    expect(root('02-00-00-00-00-0B', '0200.0000.000a', '02:00:00:00:00:0C')).toBe('sw2');
    expect(root('02:00:00:00:00:0b', '02:00:00:00:00:0C', '02000000000A')).toBe('sw3');
  });

  it('a switch with no MAC comes after every one that has it; what is not a MAC is none', () => {
    const root = (one?: string, two?: string, three?: string) =>
      rootsOf(ring({ mac: one }, { mac: two }, { mac: three })).sw1;
    expect(root(undefined, undefined, 'ff:ff:ff:ff:ff:fe')).toBe('sw3');
    expect(root(undefined, 'ff:ff:ff:ff:ff:fe', undefined)).toBe('sw2');
    expect(root('', '00:00:01', 'ff:ff:ff:ff:ff:fe')).toBe('sw3');
    expect(root('not a mac', 'zz:00:00:00:00:00')).toBe('sw1');
  });

  it('with nothing else to tell them apart, is the one drawn first', () => {
    expect(rootsOf(ring())).toEqual({ sw1: 'sw1', sw2: 'sw1', sw3: 'sw1' });
    expect(rootsOf(ring({ mac: '02:00:00:00:00:01' }, { mac: '02-00-00-00-00-01' })).sw3).toBe('sw1');
    const { devices, connections } = ring();
    expect(rootsOf(topo([...devices].reverse(), connections)).sw1).toBe('sw3');
  });

  it('is told with the cost of the way to it, the priority and the MAC of each switch', () => {
    const { switches } = spanningTree(
      ring({}, { mac: '02-00-00-00-00-0A' }, { mac: 'nothing', ...priority(40960) })
    );
    expect(
      [...switches.values()].map(s => [s.device.id, s.priority, s.mac, s.root.id, s.rootCost, s.rootPort?.connection.id])
    ).toEqual([
      ['sw1', 32768, undefined, 'sw2', 20000, 'a'],
      ['sw2', 32768, '02-00-00-00-00-0A', 'sw2', 0, undefined],
      ['sw3', 40960, undefined, 'sw2', 20000, 'c'],
    ]);
  });

  it('each part of the drawing that is not joined to the others has its own', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), sw('sw3'), sw('sw4'), sw('sw5', priority(4096))],
      [wire('sw1', 1, 'sw2', 1), wire('sw3', 1, 'sw4', 1), wire('sw4', 2, 'sw5', 1)]
    );
    expect(rootsOf(drawing)).toEqual({ sw1: 'sw1', sw2: 'sw1', sw3: 'sw5', sw4: 'sw5', sw5: 'sw5' });
  });
});

describe('the cost of a port', () => {
  /** The cost of a cable between two ports with these speeds, the same at both ends */
  const costOf = (one: Port['speed'], other: Port['speed']) => {
    const drawing = topo(
      [sw('sw1', {}, { 1: { speed: one } }), sw('sw2', {}, { 1: { speed: other } })],
      [wire('sw1', 1, 'sw2', 1, 'a')]
    );
    const tree = spanningTree(drawing);
    const near = stpPortAt(tree, drawing.connections[0], 'source');
    const far = stpPortAt(tree, drawing.connections[0], 'target');
    expect(near?.cost).toBe(far?.cost);
    expect(tree.switches.get('sw2')?.rootCost).toBe(far?.cost);
    return far?.cost;
  };

  it.each([
    ['10M', 2_000_000],
    ['100M', 200_000],
    ['1G', 20_000],
    ['2.5G', 8_000],
    ['10G', 2_000],
    ['auto', 20_000],
    [undefined, 20_000],
  ] as const)('both ends at %s: %d', (speed, cost) => {
    expect(costOf(speed, speed)).toBe(cost);
  });

  it.each([
    ['10G', '1G', 20_000],
    ['1G', '10G', 20_000],
    ['100M', '2.5G', 200_000],
    ['10M', '10G', 2_000_000],
    ['2.5G', '10G', 8_000],
    ['auto', '10G', 2_000],
    ['10M', 'auto', 2_000_000],
    [undefined, '100M', 200_000],
    ['2.5G', undefined, 8_000],
    ['auto', undefined, 20_000],
  ] as const)('%s and %s: the lower of the two, auto follows the other end (%d)', (one, other, cost) => {
    expect(costOf(one, other)).toBe(cost);
  });

  it('an end that is not attached to a port follows the other', () => {
    const drawing = topo(
      [sw('sw1', {}, { 1: { speed: '10G' } }), sw('sw2')],
      [link('sw1', 'sw2', { id: 'a', sourcePort: 1 }), link('sw1', 'sw2', { id: 'b' })]
    );
    const { ports } = spanningTree(drawing).switches.get('sw2')!;
    expect(ports.map(p => p.cost)).toEqual([2_000, 20_000]);
  });

  it('the card of an end device counts as the port of a switch', () => {
    const drawing = topo(
      [sw('sw1'), device({ id: 'pc', nics: [nic({ ip: '10.0.0.1', speed: '100M' })] })],
      [cable('pc', 'sw1', 1)]
    );
    expect(spanningTree(drawing).switches.get('sw1')?.ports.map(p => [p.role, p.cost])).toEqual([
      ['designated', 200_000],
    ]);
  });

  it('adds up on the way, and the cheapest way wins over the shortest', () => {
    // sw1–sw3 directly at 100M (200000), or by sw2 at 1G (40000)
    const drawing = topo([sw('sw1', {}, { 2: { speed: '100M' } }), sw('sw2'), sw('sw3')], ringCables);
    const tree = spanningTree(drawing);
    expect(roles(tree)).toEqual([
      'sw1 (root): a designated, b designated',
      'sw2: a root, c designated',
      'sw3: b alternate, c root',
    ]);
    expect(tree.switches.get('sw3')?.rootCost).toBe(40_000);
    expect(blockedEnds(drawing, tree)).toEqual(['b@sw3']);
  });
});

describe('the roles of the ports', () => {
  it('a ring of three: the end farthest from the root is blocked', () => {
    const tree = spanningTree(ring());
    expect(roles(tree)).toEqual([
      'sw1 (root): a designated, b designated',
      'sw2: a root, c designated',
      'sw3: b root, c alternate',
    ]);
    expect(tree.blocked).toEqual(new Map([['c', new Set(['target'])]]));
    expect(tree.switches.get('sw3')?.ports.map(p => p.state)).toEqual(['forwarding', 'blocked']);
    expect(tree.switches.get('sw3')?.rootPort).toBe(tree.switches.get('sw3')?.ports[0]);
    expect(tree.storms).toEqual([]);
  });

  it('between two switches as far from the root, the lowest identity carries the segment', () => {
    const low = { stp: { enabled: true, priority: 4096 } };
    expect(blockedOf(ring(low, { mac: '02:00:00:00:00:09' }, { mac: '02:00:00:00:00:08' }))).toEqual(['c@sw2']);
    expect(blockedOf(ring(low, { mac: '02:00:00:00:00:08' }, { mac: '02:00:00:00:00:09' }))).toEqual(['c@sw3']);
    // and with the MACs deciding the root too: sw3, then sw2, then sw1 that has none
    expect(blockedOf(ring({}, { mac: '02:00:00:00:00:09' }, { mac: '02:00:00:00:00:08' }))).toEqual(['a@sw1']);
  });

  it('the cost comes before the identity: the switch nearest to the root carries the segment', () => {
    // sw2 is the lowest after the root, and farther from it than sw3
    const drawing = topo(
      [
        sw('sw1', { stp: { enabled: true, priority: 0 } }, { 1: { speed: '100M' } }),
        sw('sw2', { stp: { enabled: true, priority: 4096 } }),
        sw('sw3'),
      ],
      ringCables
    );
    expect(roles(spanningTree(drawing))).toEqual([
      'sw1 (root): a designated, b designated',
      'sw2: a alternate, c root',
      'sw3: b root, c designated',
    ]);
  });

  it('a square: the switch opposite the root takes the way by the lowest identity', () => {
    const square = (two: Partial<NetworkDevice> = {}, three: Partial<NetworkDevice> = {}) =>
      topo(
        [sw('sw1', { stp: { enabled: true, priority: 0 } }), sw('sw2', two), sw('sw3', three), sw('sw4')],
        [
          wire('sw1', 1, 'sw2', 1, 'a'),
          wire('sw1', 2, 'sw3', 1, 'b'),
          wire('sw2', 2, 'sw4', 1, 'c'),
          wire('sw3', 2, 'sw4', 2, 'd'),
        ]
      );
    expect(roles(spanningTree(square()))).toEqual([
      'sw1 (root): a designated, b designated',
      'sw2: a root, c designated',
      'sw3: b root, d designated',
      'sw4: c root, d alternate',
    ]);
    // (its own port id comes after: not its port 1, but the way by sw3)
    const turned = square({}, { mac: '02:00:00:00:00:01' });
    expect(spanningTree(turned).switches.get('sw4')?.rootPort?.connection.id).toBe('d');
    expect(blockedOf(turned)).toEqual(['c@sw4']);
  });

  it("two cables between two switches: the upstream switch's lowest port id wins, not one's own", () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2')],
      [wire('sw1', 5, 'sw2', 1, 'up-5'), wire('sw1', 2, 'sw2', 8, 'up-2')]
    );
    expect(roles(spanningTree(drawing))).toEqual([
      'sw1 (root): up-5 designated, up-2 designated',
      'sw2: up-5 alternate, up-2 root',
    ]);
    expect(blockedOf(drawing)).toEqual(['up-5@sw2']);
  });

  it("with the upstream port the same (a hub between), one's own lowest port id wins", () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), device({ id: 'hub', type: 'Hub', ports: [port(1), port(2), port(3)] })],
      [wire('sw1', 1, 'hub', 1, 'up'), wire('sw2', 7, 'hub', 2, 'seven'), wire('sw2', 3, 'hub', 3, 'three')]
    );
    expect(roles(spanningTree(drawing))).toEqual(['sw1 (root): up designated', 'sw2: seven alternate, three root']);
  });

  it('a port number comes before an end not attached to one, and those follow the order of the cables', () => {
    const cables = [
      link('sw1', 'sw2', { id: 'loose-1' }),
      link('sw1', 'sw2', { id: 'loose-2', targetPort: 1 }),
      wire('sw1', 8, 'sw2', 8, 'eight'),
    ];
    const tree = spanningTree(topo([sw('sw1'), sw('sw2')], cables));
    expect(tree.switches.get('sw2')?.rootPort?.connection.id).toBe('eight');
    const loose = spanningTree(topo([sw('sw1'), sw('sw2')], cables.slice(0, 2)));
    expect(loose.switches.get('sw2')?.rootPort?.connection.id).toBe('loose-1');
  });

  it('a binding to a port the switch does not have, or to a card, is no port number', () => {
    const drawing = topo(
      [sw('sw1', { nics: [nic()] }), sw('sw2')],
      [
        link('sw1', 'sw2', { id: 'gone', sourcePort: 99, targetPort: 1 }),
        link('sw1', 'sw2', { id: 'card', sourceNic: 'nic-1', targetPort: 2 }),
        wire('sw1', 8, 'sw2', 8, 'eight'),
      ]
    );
    expect(spanningTree(drawing).switches.get('sw2')?.rootPort?.connection.id).toBe('eight');
    expect(blockedOf(drawing)).toEqual(['gone@sw2', 'card@sw2']);
  });

  it('the ports are in the order of the cables of the drawing, whichever way they are drawn', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), host('pc', '10.0.0.1')],
      [wire('sw2', 5, 'sw1', 5, 'x'), cable('pc', 'sw1', 1), wire('sw1', 2, 'sw2', 2, 'y')]
    );
    const { ports } = spanningTree(drawing).switches.get('sw1')!;
    expect(ports.map(p => [p.connection.id, p.end])).toEqual([
      ['x', 'target'],
      ['pc--sw1', 'target'],
      ['y', 'source'],
    ]);
    // port 2 of the root comes before its port 5
    expect(blockedOf(drawing)).toEqual(['x@sw2']);
  });

  it('every cable to an end device or a router stays open', () => {
    const drawing = topo(
      [
        ...ring().devices,
        host('pc', '10.0.0.1'),
        device({ id: 'r', type: 'Router', ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '10.0.1.2' })] }),
      ],
      [...ringCables, cable('pc', 'sw3', 5), wire('r', 1, 'sw3', 6, 'r1'), wire('r', 2, 'sw3', 7, 'r2')]
    );
    expect(blockedOf(drawing)).toEqual(['c@sw3']);
    expect(spanningTree(drawing).switches.get('sw3')?.ports.map(p => p.role)).toEqual([
      'root',
      'alternate',
      'designated',
      'designated',
      'designated',
    ]);
  });
});

describe('transparent bridges', () => {
  const hub = (id: string) => device({ id, type: 'Hub', ports: [1, 2, 3, 4].map(n => port(n)) });

  it('a ring with one switch that takes part: one of its two ends is blocked, as a backup', () => {
    const drawing = topo([off('sw1'), sw('sw2'), off('sw3')], ringCables);
    const tree = spanningTree(drawing);
    expect(roles(tree)).toEqual(['sw2 (root): a designated, c backup']);
    expect(blockedEnds(drawing, tree)).toEqual(['c@sw2']);
    expect(tree.storms).toEqual([]);
  });

  it('a ring with two switches that take part and one that does not', () => {
    const drawing = topo([sw('sw1'), sw('sw2'), off('sw3')], ringCables);
    // sw1 and sw2 see each other on `a`, and on the segment of `b` and `c`
    const tree = spanningTree(drawing);
    expect(roles(tree)).toEqual(['sw1 (root): a designated, b designated', 'sw2: a root, c alternate']);
    expect(blockedEnds(drawing, tree)).toEqual(['c@sw2']);
  });

  it('switches on one hub share a segment: one carries it, the others reach the root by it', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), sw('sw3'), hub('hub')],
      [
        wire('sw1', 1, 'hub', 1, 'a'),
        wire('sw2', 1, 'hub', 2, 'b'),
        wire('sw3', 1, 'hub', 3, 'c'),
        wire('sw2', 2, 'sw3', 2, 'd'),
      ]
    );
    const tree = spanningTree(drawing);
    expect(roles(tree)).toEqual(['sw1 (root): a designated', 'sw2: b root, d designated', 'sw3: c root, d alternate']);
    expect(blockedEnds(drawing, tree)).toEqual(['d@sw3']);
  });

  it('a second end on a segment is an alternate when another switch carries it, a backup when its own does', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), hub('hub')],
      [
        wire('sw1', 1, 'hub', 1, 'a'),
        wire('sw1', 2, 'hub', 2, 'a2'),
        wire('sw2', 1, 'hub', 3, 'b'),
        wire('sw2', 2, 'hub', 4, 'b2'),
      ]
    );
    expect(roles(spanningTree(drawing))).toEqual(['sw1 (root): a designated, a2 backup', 'sw2: b root, b2 alternate']);
    expect(blockedOf(drawing)).toEqual(['a2@sw1', 'b2@sw2']);
  });

  it('a chain of hubs and access points is one segment, whatever order it is drawn in', () => {
    const ap = device({ id: 'ap', type: 'AccessPoint' });
    const cables = [
      wire('sw1', 1, 'hub1', 1, 'a'),
      wire('sw2', 1, 'hub2', 1, 'b'),
      link('hub1', 'ap', { id: 'm1', sourcePort: 2 }),
      link('ap', 'hub2', { id: 'm2', targetPort: 2 }),
      wire('sw1', 2, 'sw2', 2, 'd'),
    ];
    const orders = [cables, [...cables].reverse(), [2, 0, 4, 3, 1].map(at => cables[at])];
    for (const order of orders) {
      const drawing = topo([sw('sw1'), sw('sw2'), hub('hub1'), hub('hub2'), ap], order);
      const { ports } = spanningTree(drawing).switches.get('sw2')!;
      expect(ports.map(p => [p.connection.id, p.role]).sort()).toEqual([
        ['b', 'root'],
        ['d', 'alternate'],
      ]);
    }
  });

  it('the cost is the one of the cable of each switch, not of what is beyond the bridge', () => {
    const drawing = topo(
      [sw('sw1', {}, { 1: { speed: '10M' } }), sw('sw2', {}, { 1: { speed: '10G' } }), hub('hub')],
      [wire('sw1', 1, 'hub', 1, 'a'), wire('sw2', 1, 'hub', 2, 'b')]
    );
    const tree = spanningTree(drawing);
    expect(tree.switches.get('sw2')?.rootCost).toBe(2_000);
    expect(tree.switches.get('sw1')?.ports[0].cost).toBe(2_000_000);
  });

  it('VLANs do not matter: a switch with it off carries the messages whatever its ports are set to', () => {
    const third = off('sw3', { 1: { vlan: 10, portType: 'access' }, 2: { vlan: 20, portType: 'access' } });
    expect(blockedOf(topo([sw('sw1'), sw('sw2'), third], ringCables))).toEqual(['c@sw2']);
  });

  it('a device of another kind built with ports is transparent too', () => {
    const converter = device({ id: 'sw3', type: 'Media Converter', ports: [port(1), port(2)] });
    expect(blockedOf(topo([sw('sw1'), sw('sw2'), converter], ringCables))).toEqual(['c@sw2']);
  });
});

describe('what ends a segment', () => {
  it.each([
    [
      'a router',
      device({ id: 'sw3', type: 'Router', ports: [port(1, { ip: '10.0.0.1' }), port(2, { ip: '10.0.1.1' })] }),
    ],
    ['a router without addresses', device({ id: 'sw3', type: 'Router', ports: [port(1), port(2)] })],
    ['a firewall without addresses', device({ id: 'sw3', type: 'Firewall', ports: [port(1), port(2)] })],
    ['the Internet symbol', device({ id: 'sw3', type: 'Cloud', label: 'Internet' })],
    ['a load balancer', device({ id: 'sw3', type: 'LoadBalancer' })],
    ['an end device with two cards', device({ id: 'sw3', type: 'Server', nics: [nic(), nic({ id: 'nic-2' })] })],
  ])('%s: a loop through it is not the business of spanning tree', (_, third) => {
    const tree = spanningTree(topo([sw('sw1'), sw('sw2'), third], ringCables));
    expect(roles(tree)).toEqual(['sw1 (root): a designated, b designated', 'sw2: a root, c designated']);
    expect(tree.storms).toEqual([]);
  });

  it('two switches joined only by a router are two trees', () => {
    const router = device({ id: 'r', type: 'Router', ports: [port(1), port(2)] });
    const drawing = topo([sw('sw1'), sw('sw2'), router], [wire('sw1', 1, 'r', 1), wire('r', 2, 'sw2', 1)]);
    expect(rootsOf(drawing)).toEqual({ sw1: 'sw1', sw2: 'sw2' });
  });
});

describe('cables that are not up', () => {
  it.each(['sw1', 'sw2'])('a port that is off (on %s): the cable does not count, and is in no list of ports', id => {
    const drawing = topo(
      ['sw1', 'sw2', 'sw3'].map(name => sw(name, {}, name === id ? { 1: { enabled: false } } : {})),
      ringCables
    );
    const tree = spanningTree(drawing);
    expect(roles(tree)).toEqual(['sw1 (root): b designated', 'sw2: c root', 'sw3: b root, c designated']);
    expect(tree.switches.get('sw2')?.rootCost).toBe(40_000);
    expect(stpPortAt(tree, ringCables[0], 'source')).toBeUndefined();
    expect(stpPortAt(tree, ringCables[0], 'target')).toBeUndefined();
  });

  it('a card that is off takes the port of the switch down with it', () => {
    const drawing = topo(
      [sw('sw1'), device({ id: 'pc', nics: [nic({ enabled: false })] })],
      [cable('pc', 'sw1', 1)]
    );
    expect(spanningTree(drawing).switches.get('sw1')?.ports).toEqual([]);
  });

  it('a cable that is cut opens the blocked port; a switch that is down, too', () => {
    const cutA = withFailures(ring(), broken([], ['a']));
    expect(roles(spanningTree(cutA))).toEqual(['sw1 (root): b designated', 'sw2: c root', 'sw3: b root, c designated']);
    expect(blockedOf(cutA)).toEqual([]);
    const down = withFailures(ring(), broken(['sw1']));
    expect(roles(spanningTree(down))).toEqual(['sw2 (root): c designated', 'sw3: c root']);
    expect(blockedOf(withFailures(ring(), broken([], ['c'])))).toEqual([]);
  });

  it('a cable to an end device that is down is not up', () => {
    const drawing = topo([sw('sw1'), host('pc', '10.0.0.1')], [cable('pc', 'sw1', 1)]);
    expect(spanningTree(drawing).switches.get('sw1')?.ports).toHaveLength(1);
    expect(spanningTree(withFailures(drawing, broken(['pc']))).switches.get('sw1')?.ports).toEqual([]);
  });

  it('a hub that is down joins nothing', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2'), device({ id: 'hub', type: 'Hub', ports: [port(1), port(2)] })],
      [wire('sw1', 1, 'hub', 1), wire('sw2', 1, 'hub', 2)]
    );
    expect(rootsOf(drawing)).toEqual({ sw1: 'sw1', sw2: 'sw1' });
    expect(rootsOf(withFailures(drawing, broken(['hub'])))).toEqual({ sw1: 'sw1', sw2: 'sw2' });
  });

  it('a cable from a device to itself, or to a device that is not there, is no cable', () => {
    const drawing = topo(
      [sw('sw1'), sw('sw2')],
      [wire('sw1', 1, 'sw1', 2, 'self'), wire('sw1', 3, 'gone', 1, 'lost'), wire('sw1', 4, 'sw2', 1, 'a')]
    );
    expect(roles(spanningTree(drawing))).toEqual(['sw1 (root): a designated', 'sw2: a root']);
  });
});

describe('reading the tree', () => {
  it('stpPortAt: the port at one end of a cable, undefined where nobody takes part', () => {
    const drawing = topo([...ring().devices, host('pc', '10.0.0.1')], [...ringCables, cable('pc', 'sw3', 5)]);
    const tree = spanningTree(drawing);
    const [, , c, pc] = drawing.connections;
    expect(stpPortAt(tree, c, 'target')).toMatchObject({ end: 'target', role: 'alternate', state: 'blocked', cost: 20_000 });
    expect(stpPortAt(tree, c, 'source')).toMatchObject({ end: 'source', role: 'designated', state: 'forwarding' });
    expect(stpPortAt(tree, pc, 'source')).toBeUndefined();
    expect(stpPortAt(tree, pc, 'target')?.role).toBe('designated');
    expect(isEndBlocked(tree, 'c', 'target')).toBe(true);
    expect(isEndBlocked(tree, 'c', 'source')).toBe(false);
    expect(isEndBlocked(tree, 'no such cable', 'source')).toBe(false);
  });

  it('endName: the port with its switch, or the way it looks when there is no port', () => {
    const drawing = topo(
      [
        sw('sw1', { label: 'SW-1' }),
        sw('sw2', { label: 'SW-2' }),
        device({ id: 'ap', type: 'AccessPoint', label: 'AP', nics: [nic()] }),
      ],
      [
        wire('sw1', 7, 'sw2', 1, 'a'),
        link('sw1', 'sw2', { id: 'loose' }),
        link('sw1', 'ap', { id: 'w', targetNic: 'nic-1' }),
      ]
    );
    const [a, loose, w] = drawing.connections;
    expect(endName(drawing, a, 'source')).toBe('port 7 on SW-1');
    expect(endName(drawing, a, 'target')).toBe('port 1 on SW-2');
    expect(endName(drawing, loose, 'source')).toBe('the port of SW-1 towards SW-2');
    expect(endName(drawing, loose, 'target')).toBe('the port of SW-2 towards SW-1');
    expect(endName(drawing, w, 'target')).toBe('interface eth0 on AP');
  });

  it('openedEnds: what was blocked with nothing broken and carries traffic now', () => {
    expect(openedEnds(ring())).toBeUndefined();
    expect(openedEnds(withFailures(ring(), broken([], ['a'])))).toEqual(new Map([['c', 'target']]));
    expect(openedEnds(withFailures(ring(), broken(['sw1'])))).toEqual(new Map([['c', 'target']]));
    // the blocked cable itself, or the switch it is on: nothing opens
    expect(openedEnds(withFailures(ring(), broken([], ['c'])))).toBeUndefined();
    expect(openedEnds(withFailures(ring(), broken(['sw3'])))).toBeUndefined();
    // of two rings, only the one something broke in: the other stays blocked
    const two = topo(
      [...ring().devices, sw('sw4'), sw('sw5')],
      [...ring().connections, wire('sw1', 6, 'sw4', 1, 'd'), wire('sw1', 7, 'sw5', 1, 'e'), wire('sw4', 2, 'sw5', 2, 'f')]
    );
    expect(openedEnds(withFailures(two, broken([], ['d'])))).toEqual(new Map([['f', 'target']]));
    // a drawing with nothing blocked has nothing to open
    const line = topo([sw('sw1'), sw('sw2')], [ringCables[0]]);
    expect(openedEnds(withFailures(line, broken([], ['a'])))).toBeUndefined();
  });

  it('is worked out once per drawing and failures while a memo is in force, and every time without one', () => {
    const drawing = ring();
    const cutA = withFailures(drawing, broken([], ['a']));
    expect(spanningTree(drawing)).not.toBe(spanningTree(drawing));
    withMemo(createMemo(), () => {
      const intact = spanningTree(drawing);
      const cut = spanningTree(cutA);
      expect(spanningTree(drawing)).toBe(intact);
      expect(spanningTree({ ...drawing })).toBe(intact);
      expect(spanningTree(cutA)).toBe(cut);
      expect(blockedEnds(drawing, intact)).toEqual(['c@sw3']);
      expect(blockedEnds(drawing, cut)).toEqual([]);
      expect(openedEnds(cutA)).toEqual(new Map([['c', 'target']]));
      expect(openedEnds(drawing)).toBeUndefined();
      expect(spanningTree(withFailures(drawing, broken([], ['b'])))).not.toBe(cut);
    });
  });
});

// ---------- any drawing ----------

/** A generator of numbers with a seed of its own: the same drawings every time (mulberry32) */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A small drawing: switches that take part (with MACs and priorities), an end
 * device on each, a router, and cables between them here and there, more
 * than one between two of them too; some ports off, some cables cut, a
 * switch down now and then. `transparent`: some of the switches do not take
 * part, some are hubs.
 */
function make(seed: number, transparent: boolean): { drawing: Topology; failures: Failures } {
  const next = numbers(seed);
  const upTo = (count: number) => Math.floor(next() * count);
  const speeds: Array<Port['speed']> = ['10M', '100M', '1G', '2.5G', '10G', 'auto', undefined];
  const bridges: NetworkDevice[] = Array.from({ length: 3 + upTo(5) }, (_, at) => {
    const ports = Array.from({ length: 24 }, (_unused, n) => port(n + 1, { speed: speeds[upTo(speeds.length)] }));
    const kind = transparent ? next() : 0;
    const id = `b${at}`;
    if (kind > 0.85) return device({ id, type: 'Hub', ports });
    if (kind > 0.6) return switchWith(id, ports, { stp: { enabled: false } });
    const hex = (value: number) => value.toString(16).padStart(2, '0');
    return switchWith(id, ports, {
      // (each its own, in no order)
      mac: `02:00:00:00:${hex(upTo(256))}:${hex(at)}`,
      ...(next() > 0.6 ? { stp: { enabled: true, priority: upTo(3) * 4096 } } : {}),
    });
  });
  const used = new Map<string, number>();
  const portOf = (id: string) => {
    const at = (used.get(id) ?? 0) + 1;
    used.set(id, at);
    return at;
  };
  const connections: NetworkConnection[] = [];
  const count = upTo(bridges.length * 2) + 1;
  for (let at = 0; at < count; at++) {
    const [a, b] = [bridges[upTo(bridges.length)].id, bridges[upTo(bridges.length)].id];
    if (a !== b) connections.push(wire(a, portOf(a), b, portOf(b), `c${at}`));
  }
  const hosts = bridges.map((_, at) => host(`h${at}`, `10.0.0.${at + 1}`));
  bridges.forEach((bridge, at) => connections.push(cable(`h${at}`, bridge.id, portOf(bridge.id))));
  const router = device({
    id: 'r',
    type: 'Router',
    ports: [port(1, { ip: '10.9.0.1' }), port(2, { ip: '10.9.1.1' })],
  });
  bridges.slice(0, 2).forEach((bridge, at) => {
    connections.push(wire('r', at + 1, bridge.id, portOf(bridge.id), `r${at}`));
  });
  const failures = broken(
    next() > 0.7 ? [bridges[upTo(bridges.length)].id] : [],
    connections.filter(() => next() > 0.85).map(c => c.id)
  );
  for (const bridge of bridges) if (next() > 0.8) bridge.ports![upTo(4)].enabled = false;
  return { drawing: topo([...bridges, ...hosts, router], connections), failures };
}

/** Groups of names, joined two at a time; `join` is false when they were one group already */
function groups() {
  const parent = new Map<string, string>();
  const top = (name: string): string => {
    let at = name;
    for (let up = parent.get(at); up !== undefined; up = parent.get(at)) at = up;
    return at;
  };
  return {
    join: (a: string, b: string): boolean => {
      const [one, other] = [top(a), top(b)];
      if (one !== other) parent.set(one, other);
      return one !== other;
    },
    same: (a: string, b: string) => top(a) === top(b),
    of: top,
  };
}

/** The cables of a drawing that are up, worked out here on their own */
function up({ devices, connections, failures }: Topology): NetworkConnection[] {
  return connections.filter(connection => {
    const ends = [connection.source, connection.target].map(id => devices.find(d => d.id === id)!);
    return (
      !failures?.connections.includes(connection.id) &&
      ends.every(d => !failures?.devices.includes(d.id) && boundInterface(connection, d)?.enabled !== false)
    );
  });
}

/** The segment each cable is on: cables with a transparent bridge in common are on one */
function segments(drawing: Topology): (connection: NetworkConnection) => string {
  const parts = groups();
  const known = new Set(
    drawing.devices.filter(d => forwardingRole(d) === 'bridge' && !runsSpanningTree(d)).map(d => d.id)
  );
  for (const { id, source, target } of up(drawing)) {
    for (const end of [source, target]) if (known.has(end)) parts.join(`cable ${id}`, `bridge ${end}`);
  }
  return connection => parts.of(`cable ${connection.id}`);
}

const SEEDS = Array.from({ length: 300 }, (_, at) => at + 1);

/** The tree of a drawing keeps its promises */
function checkTree(drawing: Topology, what: string): void {
  const tree = spanningTree(drawing);
  const segmentOf = segments(drawing);
  const cables = up(drawing);
  const everything = groups();
  const open = groups();
  const designated = new Map<string, number>();
  const list = [...tree.switches.values()];

  for (const entry of list) {
    const at = `switch ${entry.device.id}`;
    const own = cables.filter(c => c.source === entry.device.id || c.target === entry.device.id);
    expect(entry.ports.map(p => p.connection.id), what).toEqual(own.map(c => c.id));
    for (const { connection, end, role, state } of entry.ports) {
      const segment = segmentOf(connection);
      everything.join(at, segment);
      expect(connection[end], what).toBe(entry.device.id);
      expect(state === 'blocked', what).toBe(role === 'alternate' || role === 'backup');
      expect(isEndBlocked(tree, connection.id, end), what).toBe(state === 'blocked');
      if (role === 'designated') designated.set(segment, (designated.get(segment) ?? 0) + 1);
      // no loop: what a port that forwards joins was not joined yet
      if (state === 'forwarding') expect(open.join(at, segment), `${what}: a loop by ${connection.id}`).toBe(true);
    }
    const rootPorts = entry.ports.filter(p => p.role === 'root');
    expect(rootPorts, what).toHaveLength(entry.root === entry.device ? 0 : 1);
    expect(entry.rootPort, what).toBe(rootPorts[0]);
  }
  // one port carries each segment
  expect([...designated.values()].every(count => count === 1), what).toBe(true);

  const identity = (s: (typeof list)[number]) => `${String(s.priority).padStart(5, '0')} ${s.mac}`;
  for (const a of list) {
    const together = list.filter(b => everything.same(`switch ${a.device.id}`, `switch ${b.device.id}`));
    for (const b of list) {
      // it spans: what is joined by cables is joined by the ports that forward
      const joined = together.includes(b);
      expect(open.same(`switch ${a.device.id}`, `switch ${b.device.id}`), what).toBe(joined);
      expect(a.root === b.root, what).toBe(joined);
    }
    // the root is the lowest of its part
    expect(identity(tree.switches.get(a.root.id)!), what).toBe(together.map(identity).sort()[0]);
  }

  // the cost is the lowest there is (the slow way: again and again until nothing changes)
  const cost = new Map(list.map(s => [s.device.id, s.root === s.device ? 0 : Infinity] as const));
  for (let turn = 0; turn < list.length; turn++) {
    for (const s of list) {
      for (const p of s.ports) {
        for (const other of list) {
          if (other === s || !other.ports.some(q => segmentOf(q.connection) === segmentOf(p.connection))) continue;
          cost.set(s.device.id, Math.min(cost.get(s.device.id)!, cost.get(other.device.id)! + p.cost));
        }
      }
    }
  }
  expect(list.map(s => s.rootCost), what).toEqual(list.map(s => cost.get(s.device.id)));
}

describe('whatever the drawing', () => {
  it('the ports that forward make no loop, and join everything that cables join', () => {
    let loops = 0;
    for (const seed of SEEDS) {
      const { drawing, failures } = make(seed, true);
      checkTree(drawing, `drawing ${seed}`);
      checkTree(withFailures(drawing, failures), `drawing ${seed}, broken`);
      if (spanningTree(drawing).blocked.size > 0) loops += 1;
    }
    // (the drawings are worth asking about: many of them have loops)
    expect(loops).toBeGreaterThan(100);
  });

  it('the order things are drawn in does not matter, when every switch has its MAC', () => {
    const told = (drawing: Topology) =>
      [...spanningTree(drawing).switches.values()]
        .map(s => {
          const ports = s.ports.map(p => `${p.connection.id}/${p.end} ${p.role}`).sort();
          return `${s.device.id} ${s.root.id} ${s.rootCost}: ${ports.join(', ')}`;
        })
        .sort();
    for (const seed of SEEDS.slice(0, 100)) {
      const { drawing, failures } = make(seed, true);
      const next = numbers(seed + 1000);
      const shuffled = <T>(list: T[]): T[] =>
        list.map(item => ({ item, at: next() })).sort((a, b) => a.at - b.at).map(({ item }) => item);
      const turned = topo(shuffled(drawing.devices), shuffled(drawing.connections));
      for (const broke of [undefined, failures]) {
        expect(told(withFailures(turned, broke)), `drawing ${seed}`).toEqual(told(withFailures(drawing, broke)));
      }
    }
  });

  it('with spanning tree on every switch there is no storm, and a packet arrives exactly where cables lead', () => {
    for (const seed of SEEDS.slice(0, 60)) {
      const { drawing, failures } = make(seed, false);
      for (const broke of [undefined, failures]) {
        const now = withFailures(drawing, broke);
        expect(spanningTree(now).storms).toEqual([]);
        const joined = groups();
        for (const { source, target } of up(now)) if (source !== 'r') joined.join(source, target);
        const hosts = drawing.devices.filter(d => d.id.startsWith('h'));
        for (const from of hosts) {
          for (const to of hosts) {
            if (from === to) continue;
            const what = `drawing ${seed}: ${from.id} to ${to.id}`;
            const { verdict, failureReason } = traceRoute(from.id, to.id, now);
            expect(verdict === 'success', what).toBe(joined.same(from.id, to.id));
            // a blocked port is never why: there is another way
            expect(failureReason ?? '', what).not.toContain('spanning tree');
          }
        }
      }
    }
  });

  it('a storm is told exactly where a loop without a switch that takes part is', () => {
    let storms = 0;
    for (const seed of SEEDS) {
      const { drawing, failures } = make(seed, true);
      for (const broke of [undefined, failures]) {
        const now = withFailures(drawing, broke);
        const transparent = drawing.devices.filter(d => forwardingRole(d) === 'bridge' && !runsSpanningTree(d));
        const among = up(now).filter(c =>
          [c.source, c.target].every(id => transparent.some(bridge => bridge.id === id))
        );
        // A cable is on a loop when its two ends are joined without it, too
        const looping = among.filter(c => {
          const rest = groups();
          for (const other of among) if (other !== c) rest.join(other.source, other.target);
          return rest.same(c.source, c.target);
        });
        const inLoops = new Set(looping.flatMap(c => [c.source, c.target]));
        // (a loop of hubs alone is not judged)
        const withSwitch = [...inLoops].filter(id => transparent.some(d => d.id === id && d.type === 'Switch'));
        const told = new Set(spanningTree(now).storms.flatMap(s => s.devices.map(d => d.id)));
        expect(withSwitch.filter(id => !told.has(id)), `drawing ${seed}`).toEqual([]);
        expect([...told].filter(id => !inLoops.has(id)), `drawing ${seed}`).toEqual([]);
        if (told.size > 0) storms += 1;
      }
    }
    expect(storms).toBeGreaterThan(20);
  });
});
