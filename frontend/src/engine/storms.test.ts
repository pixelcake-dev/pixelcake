/**
 * Broadcast storms: the loops that no switch breaks, the VLANs that go round
 * them, and what they take down.
 */

import { describe, it, expect } from 'vitest';
import { device, host, link, port, switchWith, topo } from '@/test/networkFixtures';
import type { NetworkConnection, NetworkDevice, Port } from '@/types';
import type { Failures, Topology } from './types';
import { withFailures } from './failures';
import { spanningTree, stormAt, stormReason } from './stp';

const broken = (devices: string[] = [], connections: string[] = []): Failures => ({ devices, connections });

/** A switch with eight plain ports, `settings` on some of them */
function sw(id: string, settings: Record<number, Partial<Port>> = {}, overrides: Partial<NetworkDevice> = {}) {
  return switchWith(
    id,
    Array.from({ length: 8 }, (_, i) => port(i + 1, settings[i + 1])),
    overrides
  );
}

/** A switch with spanning tree turned off */
const off = (id: string, settings: Record<number, Partial<Port>> = {}) =>
  sw(id, settings, { stp: { enabled: false } });

/** Cable between two ports */
const wire = (a: string, portA: number, b: string, portB: number, id?: string): NetworkConnection =>
  link(a, b, { sourcePort: portA, targetPort: portB, ...(id ? { id } : {}) });

/** Cable from the NIC of an end device to a port */
const cable = (hostId: string, otherId: string, portId: number): NetworkConnection =>
  link(hostId, otherId, { sourceNic: 'nic-1', targetPort: portId });

/** `a` sw1–sw2, `b` sw1–sw3, `c` sw2–sw3 */
const ringCables = [
  wire('sw1', 1, 'sw2', 1, 'a'),
  wire('sw1', 2, 'sw3', 1, 'b'),
  wire('sw2', 2, 'sw3', 2, 'c'),
];

/** Two cables between sw1 and sw2 */
const twoCables = [wire('sw1', 1, 'sw2', 1, 'a'), wire('sw1', 2, 'sw2', 2, 'b')];

const trunk = (...vlans: number[]): Partial<Port> => ({ portType: 'trunk', vlan: vlans });
const access = (vlan: number): Partial<Port> => ({ portType: 'access', vlan });

/** The storms, as `VLANs` and the devices of the loop */
const stormsOf = (drawing: Topology) =>
  spanningTree(drawing).storms.map(({ devices, vlans }) => [
    vlans?.join(',') ?? 'all',
    devices.map(d => d.id).join(' '),
  ]);

/** The VLANs that the storms take down on a device, in order */
const stormedOn = (drawing: Topology, id: string) =>
  [...(spanningTree(drawing).stormed.get(id)?.keys() ?? [])].sort((a, b) => (a ?? 0) - (b ?? 0));

describe('the loop', () => {
  it('is one with spanning tree off on every switch of it', () => {
    const drawing = topo([off('sw1'), off('sw2'), off('sw3')], ringCables);
    const tree = spanningTree(drawing);
    expect(tree.switches.size).toBe(0);
    expect(tree.storms).toEqual([{ devices: drawing.devices }]);
    expect(stormReason(tree.storms[0])).toBe('loop without spanning tree: broadcast storm on sw1, sw2, sw3');
  });

  it.each(['sw1', 'sw2', 'sw3'])('one switch that takes part is enough to break it (%s)', which => {
    const devices = ['sw1', 'sw2', 'sw3'].map(id => (id === which ? sw(id) : off(id)));
    expect(stormsOf(topo(devices, ringCables))).toEqual([]);
    expect(spanningTree(topo(devices, ringCables)).stormed.size).toBe(0);
  });

  it('two cables between two switches are one', () => {
    expect(stormsOf(topo([off('sw1'), off('sw2')], twoCables))).toEqual([['all', 'sw1 sw2']]);
  });

  it('no loop, no storm: however many switches have it off', () => {
    expect(stormsOf(topo([off('sw1'), off('sw2'), off('sw3')], ringCables.slice(0, 2)))).toEqual([]);
  });

  it('can have access points in it, but no switch at all and it is not judged', () => {
    const ap = (id: string) => device({ id, type: 'AccessPoint', ports: [port(1), port(2), port(3)] });
    expect(stormsOf(topo([off('sw1'), ap('sw2'), ap('sw3')], ringCables))).toEqual([['all', 'sw1 sw2 sw3']]);
    expect(stormsOf(topo([ap('sw1'), ap('sw2'), ap('sw3')], ringCables))).toEqual([]);
    // a switch with it off that hangs from the loop is not in it
    const hanging = topo(
      [ap('sw1'), ap('sw2'), ap('sw3'), off('sw4')],
      [...ringCables, wire('sw1', 3, 'sw4', 1, 'd')]
    );
    expect(stormsOf(hanging)).toEqual([]);
    expect(spanningTree(hanging).stormed.size).toBe(0);
    // nor is it, with a loop that is judged next to it
    const both = topo(
      [ap('sw1'), ap('sw2'), ap('sw3'), off('sw4'), off('sw5')],
      [...ringCables, wire('sw1', 3, 'sw4', 1, 'd'), wire('sw4', 2, 'sw5', 2, 'e'), wire('sw4', 3, 'sw5', 3, 'f')]
    );
    expect(stormsOf(both)).toEqual([['all', 'sw4 sw5']]);
  });

  it.each(['Router', 'Firewall', 'Cloud', 'LoadBalancer', 'PC'])('does not go through a %s', type => {
    const third = device({ id: 'sw3', type, ...(type === 'PC' ? {} : { ports: [port(1), port(2)] }) });
    expect(stormsOf(topo([off('sw1'), off('sw2'), third], ringCables))).toEqual([]);
  });

  it('is over with a port off, a cable cut or a switch down', () => {
    const drawing = topo([off('sw1'), off('sw2'), off('sw3')], ringCables);
    expect(stormsOf(withFailures(drawing, broken([], ['b'])))).toEqual([]);
    expect(stormsOf(withFailures(drawing, broken(['sw2'])))).toEqual([]);
    expect(stormsOf(topo([off('sw1', { 2: { enabled: false } }), off('sw2'), off('sw3')], ringCables))).toEqual([]);
  });

  it('is told on its own when it only touches another, or is joined to it by a cable', () => {
    const touching = topo(
      ['sw1', 'sw2', 'sw3', 'sw4', 'sw5'].map(id => off(id)),
      [...ringCables, wire('sw3', 3, 'sw4', 1, 'd'), wire('sw3', 4, 'sw5', 1, 'e'), wire('sw4', 2, 'sw5', 2, 'f')]
    );
    expect(stormsOf(touching)).toEqual([
      ['all', 'sw1 sw2 sw3'],
      ['all', 'sw3 sw4 sw5'],
    ]);

    const joined = topo(
      ['sw1', 'sw2', 'sw3', 'sw4', 'sw5', 'sw6', 'sw7'].map(id => off(id)),
      [
        ...ringCables,
        wire('sw3', 3, 'sw4', 1, 'd'),
        wire('sw4', 2, 'sw5', 1, 'e'),
        wire('sw5', 2, 'sw6', 1, 'f'),
        wire('sw5', 3, 'sw7', 1, 'g'),
        wire('sw6', 2, 'sw7', 2, 'h'),
      ]
    );
    expect(stormsOf(joined)).toEqual([
      ['all', 'sw1 sw2 sw3'],
      ['all', 'sw5 sw6 sw7'],
    ]);
    // the one between is in neither, and hit all the same; each loop is told by its own storm
    const tree = spanningTree(joined);
    expect(stormAt(tree, 'sw1', undefined, undefined)?.storm).toBe(tree.storms[0]);
    expect(stormAt(tree, 'sw4', undefined, undefined)?.storm).toBe(tree.storms[0]);
    expect(stormAt(tree, 'sw7', undefined, undefined)?.storm).toBe(tree.storms[1]);
  });

  it('a loop that a switch in the middle cuts short is one loop with all of them', () => {
    const square = topo(
      ['sw1', 'sw2', 'sw3', 'sw4'].map(id => off(id)),
      [...ringCables, wire('sw2', 3, 'sw4', 1, 'd'), wire('sw3', 3, 'sw4', 2, 'e')]
    );
    expect(stormsOf(square)).toEqual([['all', 'sw1 sw2 sw3 sw4']]);
  });

  it('does not depend on the order of the cables', () => {
    const cables = [
      ...ringCables,
      wire('sw1', 3, 'sw2', 3, 'd'),
      wire('sw3', 4, 'sw4', 1, 'e'),
      wire('sw3', 5, 'sw4', 2, 'f'),
    ];
    const devices = ['sw1', 'sw2', 'sw3', 'sw4'].map(id => off(id));
    for (let turn = 0; turn < cables.length; turn++) {
      expect(stormsOf(topo(devices, [...cables.slice(turn), ...cables.slice(0, turn)]))).toEqual([
        ['all', 'sw1 sw2 sw3'],
        ['all', 'sw3 sw4'],
      ]);
    }
  });
});

describe('its VLANs', () => {
  it('are those that go round, and only those', () => {
    const drawing = topo(
      [
        off('sw1', { 1: trunk(10, 20), 2: trunk(10, 20) }),
        off('sw2', { 1: trunk(10, 20), 2: trunk(10, 30) }),
        off('sw3', { 1: trunk(10, 20), 2: trunk(10, 20, 30) }),
      ],
      ringCables
    );
    expect(stormsOf(drawing)).toEqual([['10', 'sw1 sw2 sw3']]);
    expect(stormedOn(drawing, 'sw1')).toEqual([10]);
    expect(stormReason(spanningTree(drawing).storms[0])).toBe(
      'loop without spanning tree: broadcast storm in VLAN 10 on sw1, sw2, sw3'
    );
  });

  it('on the same switches they make one storm, and a frame is told of its own', () => {
    const drawing = topo(
      [off('sw1', { 1: trunk(20, 10), 2: trunk(10, 20) }), off('sw2', { 1: trunk(10, 20), 2: trunk(10, 20) })],
      twoCables
    );
    const tree = spanningTree(drawing);
    expect(stormsOf(drawing)).toEqual([['10,20', 'sw1 sw2']]);
    expect(stormReason(tree.storms[0])).toBe('loop without spanning tree: broadcast storm in VLANs 10, 20 on sw1, sw2');
    const hit = stormAt(tree, 'sw2', 20, undefined);
    expect(hit && stormReason(hit.storm, hit.vlans)).toBe(
      'loop without spanning tree: broadcast storm in VLAN 20 on sw1, sw2'
    );
    expect(stormAt(tree, 'sw2', 1, undefined)).toBeUndefined();
  });

  it('a list on one cable breaks the loop for what it leaves out: here, for all of them', () => {
    const drawing = topo([off('sw1', { 1: trunk(10), 2: trunk(20) }), off('sw2', { 1: trunk(10), 2: trunk(20) })], twoCables);
    expect(stormsOf(drawing)).toEqual([]);
    expect(stormsOf(topo([off('sw1', { 1: trunk(10), 2: trunk(10) }), off('sw2', { 1: trunk(10), 2: trunk(20) })], twoCables))).toEqual([]);
  });

  it('an unknown VLAN list of a switch breaks it too', () => {
    const carries = (vlans: number[]) =>
      topo(
        [
          off('sw1', { 1: trunk(10), 2: trunk(10) }),
          { ...off('sw2', { 1: trunk(10), 2: trunk(10) }), vlan: vlans },
        ],
        twoCables
      );
    expect(stormsOf(carries([10]))).toEqual([['10', 'sw1 sw2']]);
    expect(stormsOf(carries([20]))).toEqual([]);
  });

  it('trunks that carry everything carry the VLANs written around, the default one included', () => {
    const all: Partial<Port> = { portType: 'trunk' };
    const drawing = topo(
      // sw2 has no VLAN written on it: it knows none. sw3 is not joined to them
      [off('sw1', { 1: all, 2: all, 3: access(10) }), off('sw2'), sw('sw3', { 1: access(30) })],
      twoCables
    );
    expect(stormsOf(drawing)).toEqual([['1,10', 'sw1 sw2']]);
    expect(stormedOn(drawing, 'sw1')).toEqual([1, 10]);
    // inside sw2 they are the untagged frames, and those tagged 10
    expect(stormedOn(drawing, 'sw2')).toEqual([10, undefined]);
  });

  it('are also those an end device declares for itself, and those beyond a router that carries frames', () => {
    const all: Partial<Port> = { portType: 'trunk' };
    const drawing = topo(
      [
        off('sw1', { 1: all, 2: all, 3: all, 4: access(10), 5: all }),
        off('sw2', { 1: all, 2: all, 4: access(10) }),
        host('pc', '10.0.0.1', '', { vlan: [40] }),
        device({ id: 'r', type: 'Router', ports: [port(1), port(2)] }),
        sw('sw3', { 1: all, 2: access(50) }),
      ],
      [...twoCables, cable('pc', 'sw1', 3), wire('sw1', 5, 'r', 1, 'c'), wire('r', 2, 'sw3', 1, 'd')]
    );
    expect(stormsOf(drawing)).toEqual([['1,10,40,50', 'sw1 sw2']]);
  });

  it('two access ports in one VLAN, into a switch that knows none, are a loop in that VLAN', () => {
    const drawing = topo([off('sw1', { 1: access(10), 2: access(10), 3: access(20) }), off('sw2')], twoCables);
    expect(stormsOf(drawing)).toEqual([['10', 'sw1 sw2']]);
    expect(stormedOn(drawing, 'sw1')).toEqual([10]);
    expect(stormedOn(drawing, 'sw2')).toEqual([undefined]);
  });

  it('two access ports in different VLANs are not, unless something joins the two again', () => {
    const one = off('sw1', { 1: access(10), 2: access(20), 3: access(10), 4: access(20) });
    expect(stormsOf(topo([one, off('sw2'), off('sw3')], twoCables))).toEqual([]);
    // 10 becomes 20 in sw2, and 20 becomes 10 in sw3
    const again = [wire('sw1', 3, 'sw3', 1, 'c'), wire('sw1', 4, 'sw3', 2, 'd')];
    expect(stormsOf(topo([one, off('sw2'), off('sw3')], [...twoCables, ...again]))).toEqual([['10,20', 'sw1 sw2 sw3']]);
  });

  it('a VLAN that has another number at the other end goes round all the same', () => {
    const drawing = topo(
      [off('sw1', { 1: access(10), 2: access(10) }), off('sw2', { 1: access(20), 2: access(20) })],
      twoCables
    );
    expect(stormsOf(drawing)).toEqual([['10,20', 'sw1 sw2']]);
    expect(stormedOn(drawing, 'sw1')).toEqual([10]);
    expect(stormedOn(drawing, 'sw2')).toEqual([20]);
  });

  it('round in one direction only is round; there with no way back is not', () => {
    // tagged on one side, access on the other: only towards the access port
    const around = topo(
      [off('sw1', { 1: trunk(10), 2: access(10) }), off('sw2', { 1: access(10), 2: trunk(10) })],
      twoCables
    );
    expect(stormsOf(around)).toEqual([['10', 'sw1 sw2']]);
    const away = topo(
      [off('sw1', { 1: trunk(10), 2: trunk(10) }), off('sw2', { 1: access(10), 2: access(10) })],
      twoCables
    );
    expect(stormsOf(away)).toEqual([]);
  });

  it('round different cables of the same switches, each is told with the switches it goes round', () => {
    const drawing = topo(
      [
        off('sw1', { 1: trunk(10, 20), 2: trunk(10), 3: trunk(20) }),
        off('sw2', { 1: trunk(10, 20), 2: trunk(10), 3: trunk(20) }),
        off('sw3', { 1: trunk(10), 2: trunk(10) }),
        off('sw4', { 1: trunk(20), 2: trunk(20) }),
      ],
      [...ringCables, wire('sw2', 3, 'sw4', 1, 'd'), wire('sw1', 3, 'sw4', 2, 'e')]
    );
    expect(stormsOf(drawing)).toEqual([
      ['10', 'sw1 sw2 sw3'],
      ['20', 'sw1 sw2 sw4'],
    ]);
  });
});

describe('what it takes down', () => {
  it('its VLAN on every bridge of the network, not only on the loop', () => {
    const drawing = topo(
      [
        off('sw1', { 1: access(10), 2: access(10), 3: trunk(10, 20) }),
        off('sw2', { 1: access(10), 2: access(10) }),
        // beyond: a switch that takes part, with the VLAN and another
        sw('sw3', { 1: trunk(10, 20), 2: access(10), 3: access(20), 4: trunk(20) }),
        sw('sw4'),
        sw('sw5'),
        sw('sw6', { 1: trunk(20), 2: access(20) }),
      ],
      [
        ...twoCables,
        wire('sw1', 3, 'sw3', 1, 'c'),
        wire('sw3', 2, 'sw4', 1, 'd'),
        wire('sw3', 3, 'sw5', 1, 'e'),
        wire('sw3', 4, 'sw6', 1, 'f'),
      ]
    );
    expect(stormsOf(drawing)).toEqual([['10', 'sw1 sw2']]);
    expect(['sw1', 'sw2', 'sw3', 'sw4', 'sw5', 'sw6'].map(id => stormedOn(drawing, id))).toEqual([
      [10],
      [10],
      [10],
      [undefined],
      [],
      [],
    ]);
    expect(stormAt(spanningTree(drawing), 'sw4', undefined, undefined)?.vlans).toEqual([10]);
  });

  it('not over a port that is blocked', () => {
    // sw5 is reached by its root port, in VLAN 20 only: the other way carries 10 and is blocked
    const drawing = topo(
      [
        off('sw1', { 1: access(10), 2: access(10), 3: trunk(10) }),
        off('sw2', { 1: access(10), 2: access(10) }),
        sw('sw3', { 1: trunk(10), 2: trunk(20), 3: trunk(10) }, { stp: { enabled: true, priority: 0 } }),
        sw('sw5', { 1: trunk(20), 2: trunk(10) }),
      ],
      [...twoCables, wire('sw1', 3, 'sw3', 1, 'c'), wire('sw3', 2, 'sw5', 1, 'd'), wire('sw3', 3, 'sw5', 2, 'e')]
    );
    expect(spanningTree(drawing).blocked).toEqual(new Map([['e', new Set(['target'])]]));
    expect(stormedOn(drawing, 'sw3')).toEqual([10]);
    expect(stormedOn(drawing, 'sw5')).toEqual([]);
  });

  it('nothing beyond a router', () => {
    const drawing = topo(
      [off('sw1'), off('sw2'), device({ id: 'r', type: 'Router', ports: [port(1), port(2)] }), sw('sw3')],
      [...twoCables, wire('sw2', 3, 'r', 1, 'c'), wire('r', 2, 'sw3', 1, 'd')]
    );
    expect(stormedOn(drawing, 'sw2')).toEqual([undefined]);
    expect(stormedOn(drawing, 'sw3')).toEqual([]);
    expect(stormedOn(drawing, 'r')).toEqual([]);
  });
});
