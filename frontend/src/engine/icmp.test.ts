/**
 * ICMP errors: which router sends one about a dropped packet (net or host
 * unreachable, time exceeded in a loop), how it travels back to the sender
 * as a reply to the packet, and what the sender of a ping sees.
 *
 * The chain of most tests, everything bound:
 *
 *   PC-1 ─ R1 ─ R2 ─ SW-1 ─ PC-2       192.168.10.0/24 | 10.0.0.0/24 | 192.168.30.0/24
 *                 └ PC-3               on port 3 of R2, which has no address (192.168.99.11)
 */

import { describe, it, expect } from 'vitest';
import { device, forward, host, link, nic, port, route, rule, switchWith, topo } from '@/test/networkFixtures';
import type { NetworkDevice } from '@/types';
import { withFailures } from './failures';
import { planAndEvaluateFlow } from './flows';
import { droppedAtHome, icmpAnimation, icmpTrip, senderView } from './icmp';
import { traceRoute } from './trace';
import type { Topology, TraceResult } from './types';

const TO_SERVERS = route('192.168.30.0/24', '10.0.0.2');
const TO_OFFICES = route('192.168.10.0/24', '10.0.0.1');

function chain(options: { r1?: Partial<NetworkDevice>; r2?: Partial<NetworkDevice> } = {}): Topology {
  return topo(
    [
      host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }),
      device({
        id: 'r1',
        label: 'R1',
        type: 'Router',
        ip: '192.168.10.1',
        ports: [port(1, { ip: '192.168.10.1' }), port(2, { ip: '10.0.0.1' })],
        ...options.r1,
      }),
      device({
        id: 'r2',
        label: 'R2',
        type: 'Router',
        ip: '10.0.0.2',
        ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '192.168.30.1' }), port(3)],
        ...options.r2,
      }),
      switchWith('sw1', [port(1), port(2)], { label: 'SW-1' }),
      host('pc2', '192.168.30.11', '192.168.30.1', { label: 'PC-2' }),
      host('pc3', '192.168.99.11', '192.168.99.1', { label: 'PC-3' }),
    ],
    [
      link('pc1', 'r1', { sourceNic: 'nic-1', targetPort: 1 }),
      link('r1', 'r2', { sourcePort: 2, targetPort: 1 }),
      link('r2', 'sw1', { sourcePort: 2, targetPort: 1 }),
      link('sw1', 'pc2', { sourcePort: 2, targetNic: 'nic-1' }),
      link('r2', 'pc3', { sourcePort: 3, targetNic: 'nic-1' }),
    ]
  );
}

/** Both ways routed */
const routed = (more: { r1?: Partial<NetworkDevice>; r2?: Partial<NetworkDevice> } = {}) =>
  chain({ r1: { routes: [TO_SERVERS], ...more.r1 }, r2: { routes: [TO_OFFICES], ...more.r2 } });

const cut = (t: Topology, ...connections: string[]) => withFailures(t, { devices: [], connections });
const ids = (trace: TraceResult | undefined) => trace?.hops.map(hop => hop.deviceId);

describe('who sends an ICMP error', () => {
  it('a router with no route: network unreachable, from the interface the packet came in by', () => {
    const result = traceRoute('pc1', 'pc2', chain());
    expect(result.failureReason).toBe('R1 has no route to 192.168.30.11');
    expect(result.icmpFrom).toEqual({ kind: 'net-unreachable', deviceId: 'r1', address: '192.168.10.1' });
  });

  it('a router whose only route leads nowhere, or leaves by a disabled port: network unreachable', () => {
    const lost = traceRoute('pc1', 'pc2', chain({ r1: { routes: [route('192.168.30.0/24', '172.16.0.1')] } }));
    expect(lost.failureReason).toBe(
      'R1 cannot use the route 192.168.30.0/24 via 172.16.0.1: that address is on none of its networks'
    );
    expect(lost.icmpFrom?.kind).toBe('net-unreachable');

    const off = traceRoute(
      'pc1',
      'pc2',
      routed({ r2: { ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '192.168.30.1', enabled: false }), port(3)] } })
    );
    expect(off.failureReason).toBe('port 2 on R2 is disabled');
    expect(off.icmpFrom).toEqual({ kind: 'net-unreachable', deviceId: 'r2', address: '10.0.0.2' });
  });

  it('a router whose way out is cut, or whose neighbour is down: network unreachable (it withdraws the route)', () => {
    const result = traceRoute('pc1', 'pc2', cut(routed(), 'r2--sw1'));
    expect(result.failureReason).toBe('link R2–SW-1 is down');
    expect(result.icmpFrom).toEqual({ kind: 'net-unreachable', deviceId: 'r2', address: '10.0.0.2' });

    const down = traceRoute('pc1', 'pc2', withFailures(routed(), { devices: ['sw1'], connections: [] }));
    expect(down.failureReason).toBe('SW-1 is down');
    expect(down.icmpFrom?.kind).toBe('net-unreachable');
  });

  it('a router whose way out has no cable at all: network unreachable, as for a cut one', () => {
    // SW-1 went into port 3 of R2 by mistake: port 2, the one of PC-2's network, has nothing plugged in
    const t = routed();
    t.connections = [
      ...t.connections.filter(connection => connection.id !== 'r2--sw1' && connection.id !== 'r2--pc3'),
      link('r2', 'sw1', { sourcePort: 3, targetPort: 1 }),
    ];
    const result = traceRoute('pc1', 'pc2', t);
    expect(result.failureReason).toBe('port 2 on R2 has no cable attached');
    expect(result.icmpFrom).toEqual({ kind: 'net-unreachable', deviceId: 'r2', address: '10.0.0.2' });
  });

  it('a router that cannot get the packet across its network: host unreachable', () => {
    // a cut cable further on
    const result = traceRoute('pc1', 'pc2', cut(routed(), 'sw1--pc2'));
    expect(result.failureReason).toBe('link SW-1–PC-2 is down');
    expect(result.icmpFrom).toEqual({ kind: 'host-unreachable', deviceId: 'r2', address: '10.0.0.2' });
    expect(ids(result)).toEqual(['pc1', 'r1', 'r2', 'sw1']);

    // a next hop nobody has
    const wrong = traceRoute('pc1', 'pc2', chain({ r1: { routes: [route('192.168.30.0/24', '10.0.0.9')] } }));
    expect(wrong.failureReason).toBe('R1 routes 192.168.30.0/24 via 10.0.0.9, but R2 port 1 on its network is 10.0.0.2');
    expect(wrong.icmpFrom).toEqual({ kind: 'host-unreachable', deviceId: 'r1', address: '192.168.10.1' });
  });

  it('nobody sends one about a packet dropped at its sender', () => {
    // the router itself has no route
    expect(traceRoute('r1', 'pc2', chain()).icmpFrom).toBeUndefined();
    // a computer with no gateway
    const alone = chain();
    alone.devices[0] = host('pc1', '192.168.10.11', '', { label: 'PC-1' });
    const result = traceRoute('pc1', 'pc2', alone);
    expect(result.failureReason).toBe('no default gateway configured on PC-1');
    expect(result.icmpFrom).toBeUndefined();
  });

  it('nobody sends one about a packet a firewall rule drops', () => {
    const t = routed({
      r2: {
        type: 'Firewall',
        label: 'FW',
        firewallRules: [rule('deny', 'ping', 'any', 'any')],
      },
    });
    const result = traceRoute('pc1', 'pc2', t);
    expect(result.verdict).toBe('blocked');
    expect(result.hops[result.hops.length - 1].deviceId).toBe('r2');
    expect(result.icmpFrom).toBeUndefined();
  });

  it('nobody sends one about a packet a firewall without addresses drops on the way', () => {
    // R2 reaches SW-1 across FW-T, a firewall whose ports have no address: it denies untrust → trust
    const t = routed();
    t.devices.push(
      device({
        id: 'fwt',
        label: 'FW-T',
        type: 'Firewall',
        ports: [port(1, { securityZone: 'untrust' }), port(2, { securityZone: 'trust' })],
      })
    );
    t.connections[2] = link('r2', 'fwt', { sourcePort: 2, targetPort: 1 });
    t.connections.push(link('fwt', 'sw1', { sourcePort: 2, targetPort: 1 }));
    const result = traceRoute('pc1', 'pc2', t);
    expect(result.failureReason).toBe('firewall policy on FW-T: untrust → trust denied');
    expect(ids(result)).toEqual(['pc1', 'r1', 'r2', 'fwt']);
    expect(result.icmpFrom).toBeUndefined();
  });

  it('nobody sends one about a packet a broadcast storm takes', () => {
    // two cables between SW-1 and SW-2, spanning tree off: a loop nothing breaks
    const t = routed();
    t.devices[3] = switchWith('sw1', [port(1), port(2), port(3), port(4)], { label: 'SW-1', stp: { enabled: false } });
    t.devices.push(switchWith('sw2', [port(1), port(2), port(3)], { label: 'SW-2', stp: { enabled: false } }));
    t.connections[3] = link('sw2', 'pc2', { sourcePort: 3, targetNic: 'nic-1' });
    t.connections.push(
      link('sw1', 'sw2', { id: 'one', sourcePort: 3, targetPort: 1 }),
      link('sw1', 'sw2', { id: 'two', sourcePort: 4, targetPort: 2 })
    );
    const result = traceRoute('pc1', 'pc2', t);
    expect(result.failureReason).toMatch(/^loop without spanning tree: broadcast storm/);
    expect(result.icmpFrom).toBeUndefined();
  });

  it('nobody sends one about a packet the Internet refuses for a private address', () => {
    const result = traceRoute('pc1', 'srv', edge({ nat: false }));
    expect(result.failureReason).toMatch(/^Internet does not carry private addresses: 192\.168\.1\.10/);
    expect(result.icmpFrom).toBeUndefined();
  });
});

describe('time exceeded in a routing loop', () => {
  /** R1 sends 192.168.99.0/24 to R2 (its default), R2 sends it back to R1 */
  const loop = (back: boolean) =>
    chain({
      r1: { gateway: '10.0.0.2' },
      r2: { routes: [route('192.168.99.0/24', '10.0.0.1'), ...(back ? [TO_OFFICES] : [])] },
    });

  it('comes from the router where the time to live (64) runs out; the hops and the reason stay', () => {
    const result = traceRoute('pc1', 'pc3', loop(false));
    expect(result.failureReason).toBe('routing loop: the packet comes back to R1');
    expect(ids(result)).toEqual(['pc1', 'r1', 'r2', 'r1']);
    // R1, R2, R1, R2, …: the 64th router is R2, reached from R1
    expect(result.icmpFrom).toEqual({ kind: 'time-exceeded', deviceId: 'r2', address: '10.0.0.2' });
  });

  it('is worked out with the way into the loop and the loop itself', () => {
    // PC-1 ─ R0 ─ R1 ─ R2: R0 → R1 → R2 → R1 → R2 …; the 64th is R1, reached from R2
    const t = topo(
      [
        host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }),
        device({
          id: 'r0',
          label: 'R0',
          type: 'Router',
          gateway: '10.0.1.2',
          ports: [port(1, { ip: '192.168.10.1' }), port(2, { ip: '10.0.1.1' })],
        }),
        device({
          id: 'r1',
          label: 'R1',
          type: 'Router',
          gateway: '10.0.2.2',
          routes: [route('192.168.10.0/24', '10.0.1.1')],
          ports: [port(1, { ip: '10.0.1.2' }), port(2, { ip: '10.0.2.1' })],
        }),
        device({
          id: 'r2',
          label: 'R2',
          type: 'Router',
          routes: [route('192.168.99.0/24', '10.0.2.1')],
          ports: [port(1, { ip: '10.0.2.2' }), port(2)],
        }),
        host('pc3', '192.168.99.11', '192.168.99.1', { label: 'PC-3' }),
      ],
      [
        link('pc1', 'r0', { sourceNic: 'nic-1', targetPort: 1 }),
        link('r0', 'r1', { sourcePort: 2, targetPort: 1 }),
        link('r1', 'r2', { sourcePort: 2, targetPort: 1 }),
        link('r2', 'pc3', { sourcePort: 2, targetNic: 'nic-1' }),
      ]
    );
    const result = traceRoute('pc1', 'pc3', t);
    expect(result.failureReason).toBe('routing loop: the packet comes back to R1');
    expect(result.icmpFrom).toEqual({ kind: 'time-exceeded', deviceId: 'r1', address: '10.0.2.1' });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc3', t);
    expect(ids(flow.icmp?.trace)).toEqual(['r1', 'r0', 'pc1']);
    expect(senderView(flow, t)).toEqual({ kind: 'icmp', icmp: 'time-exceeded', deviceId: 'r1', address: '10.0.2.1' });
  });

  it('goes back to the sender when the router has a way there; else the sender sees nothing', () => {
    const lost = planAndEvaluateFlow('ping', 'pc1', 'pc3', loop(false));
    expect(lost.icmp?.trace.failureReason).toBe('R2 has no route to 192.168.10.11');
    expect(senderView(lost, loop(false))).toEqual({ kind: 'timeout' });

    const back = planAndEvaluateFlow('ping', 'pc1', 'pc3', loop(true));
    expect(back.icmp?.trace.verdict).toBe('success');
    expect(ids(back.icmp?.trace)).toEqual(['r2', 'r1', 'pc1']);
    expect(senderView(back, loop(true))).toEqual({
      kind: 'icmp',
      icmp: 'time-exceeded',
      deviceId: 'r2',
      address: '10.0.0.2',
    });
  });

  it('a loop with no router that lowers the time to live has no error', () => {
    // PC-1 sends to PC-2 as its gateway, PC-2 sends to PC-1: hosts lower nothing
    const t = topo(
      [
        host('pc1', '192.168.10.11', '192.168.10.12', { label: 'PC-1' }),
        host('pc2', '192.168.10.12', '192.168.10.11', { label: 'PC-2' }),
        host('pc3', '192.168.20.13', '', { label: 'PC-3' }),
      ],
      [link('pc1', 'pc2'), link('pc2', 'pc3')]
    );
    const result = traceRoute('pc1', 'pc3', t);
    expect(result.verdict).toBe('blocked');
    expect(result.icmpFrom).toBeUndefined();
  });
});

describe('the way back of the error', () => {
  it('goes from the router to the sender of the leg, as the reply to the dropped packet', () => {
    const t = chain();
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.icmp).toMatchObject({
      kind: 'net-unreachable',
      deviceId: 'r1',
      address: '192.168.10.1',
      leg: 0,
      toId: 'pc1',
    });
    expect(flow.icmp?.trace).toMatchObject({
      verdict: 'success',
      sourceIp: '192.168.10.1',
      targetIp: '192.168.10.11',
    });
    expect(ids(flow.icmp?.trace)).toEqual(['r1', 'pc1']);
    // nobody sends an error about the error
    expect(flow.icmp?.trace.icmpFrom).toBeUndefined();
  });

  it('leaves the flow as it is: verdict, reason, legs, notes, animation', () => {
    const t = cut(routed(), 'sw1--pc2');
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.verdict).toBe('blocked');
    expect(flow.failureReason).toBe('request: link SW-1–PC-2 is down');
    expect(flow.legs.map(leg => leg.purpose)).toEqual(['request']);
    expect(flow.animationPath).toEqual(['pc1', 'r1', 'r2', 'sw1']);
    expect(flow.animationLinks).toEqual(['pc1--r1', 'r1--r2', 'r2--sw1']);
    const { icmp, ...rest } = flow;
    expect(icmp?.trace.verdict).toBe('success');
    expect(Object.keys(rest)).toEqual(['verdict', 'legs', 'animationPath', 'animationLinks', 'failureReason', 'notes']);
  });

  it('is not sent about a ping that arrives', () => {
    expect(planAndEvaluateFlow('ping', 'pc1', 'pc2', routed()).icmp).toBeUndefined();
  });

  it('gets dropped where the router has no way back: the trip says why', () => {
    // R2 cannot reach PC-1's network
    const t = cut(chain({ r1: { routes: [TO_SERVERS] } }), 'sw1--pc2');
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.icmp?.kind).toBe('host-unreachable');
    expect(flow.icmp?.trace.verdict).toBe('blocked');
    expect(flow.icmp?.trace.failureReason).toBe('R2 has no route to 192.168.10.11');
    expect(flow.icmp?.trace.icmpFrom).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });

  it('goes to the device that was pinged when its reply is dropped; the sender sees a time out', () => {
    // the request gets there; R2 has no route back
    const t = chain({ r1: { routes: [TO_SERVERS] } });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.failureReason).toBe('reply: R2 has no route to 192.168.10.11');
    expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'r2', address: '192.168.30.1', leg: 1, toId: 'pc2' });
    expect(ids(flow.icmp?.trace)).toEqual(['r2', 'sw1', 'pc2']);
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });

  it('crosses a stateful firewall that saw the request', () => {
    // PC-1 ─ FW (trust | untrust) ─ R2, which has no route to PC-9
    const t = topo(
      [
        host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }),
        device({
          id: 'fw',
          label: 'FW',
          type: 'Firewall',
          gateway: '10.0.0.2',
          ports: [
            port(1, { ip: '192.168.10.1', securityZone: 'trust' }),
            port(2, { ip: '10.0.0.1', securityZone: 'untrust' }),
          ],
        }),
        device({
          id: 'r2',
          label: 'R2',
          type: 'Router',
          routes: [TO_OFFICES],
          ports: [port(1, { ip: '10.0.0.2' }), port(2)],
        }),
        host('pc9', '172.16.0.10', '172.16.0.1', { label: 'PC-9' }),
      ],
      [
        link('pc1', 'fw', { sourceNic: 'nic-1', targetPort: 1 }),
        link('fw', 'r2', { sourcePort: 2, targetPort: 1 }),
        link('r2', 'pc9', { sourcePort: 2, targetNic: 'nic-1' }),
      ]
    );
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc9', t);
    expect(flow.failureReason).toBe('request: R2 has no route to 172.16.0.10');
    expect(ids(flow.icmp?.trace)).toEqual(['r2', 'fw', 'pc1']);
    expect(flow.icmp?.trace.verdict).toBe('success');
    expect(senderView(flow, t)).toEqual({ kind: 'icmp', icmp: 'net-unreachable', deviceId: 'r2', address: '10.0.0.2' });
  });

  it('is dropped by a stateful firewall that never saw the request', () => {
    // The request goes PC-1 → R1 → R2; R2 sends PC-1's network back through FW,
    // which sees the error come in from untrust, as a new packet
    const t = topo(
      [
        host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }),
        switchWith('sw1', [port(1), port(2), port(3)], { label: 'SW-1' }),
        device({
          id: 'r1',
          label: 'R1',
          type: 'Router',
          gateway: '10.0.0.2',
          ports: [port(1, { ip: '192.168.10.1' }), port(2, { ip: '10.0.0.1' })],
        }),
        device({
          id: 'fw',
          label: 'FW',
          type: 'Firewall',
          ports: [
            port(1, { ip: '192.168.10.254', securityZone: 'trust' }),
            port(2, { ip: '10.0.1.1', securityZone: 'untrust' }),
          ],
        }),
        device({
          id: 'r2',
          label: 'R2',
          type: 'Router',
          routes: [route('192.168.10.0/24', '10.0.1.1')],
          ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '10.0.1.2' }), port(3)],
        }),
        host('pc9', '172.16.0.10', '172.16.0.1', { label: 'PC-9' }),
      ],
      [
        link('pc1', 'sw1', { sourceNic: 'nic-1', targetPort: 1 }),
        link('sw1', 'r1', { sourcePort: 2, targetPort: 1 }),
        link('sw1', 'fw', { sourcePort: 3, targetPort: 1 }),
        link('r1', 'r2', { sourcePort: 2, targetPort: 1 }),
        link('fw', 'r2', { sourcePort: 2, targetPort: 2 }),
        link('r2', 'pc9', { sourcePort: 3, targetNic: 'nic-1' }),
      ]
    );
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc9', t);
    expect(flow.failureReason).toBe('request: R2 has no route to 172.16.0.10');
    expect(flow.icmp?.kind).toBe('net-unreachable');
    expect(ids(flow.icmp?.trace)).toEqual(['r2', 'fw']);
    expect(flow.icmp?.trace.failureReason).toBe(
      'firewall policy on FW: untrust → trust denied, and it never saw the request'
    );
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });
});

/**
 * PC-1 ─ R-Edge ─ Internet ─ R-ISP ─ Srv: R-Edge translates (NAT on port 2)
 * unless told not to; R-ISP has no route to Srv unless given one
 */
function edge(
  options: { nat?: boolean; ispRoutes?: boolean; edgeGateway?: string; internet?: boolean } = {}
): Topology {
  const { nat = true, ispRoutes = false, edgeGateway = '203.0.113.1', internet = true } = options;
  const wan = internet
    ? [link('edge', 'internet', { sourcePort: 2 }), link('internet', 'isp', { targetPort: 1 })]
    : [link('edge', 'isp', { sourcePort: 2, targetPort: 1 })];
  return topo(
    [
      host('pc1', '192.168.1.10', '192.168.1.1', { label: 'PC-1' }),
      device({
        id: 'edge',
        label: 'R-Edge',
        type: 'Router',
        gateway: edgeGateway,
        ports: [port(1, { ip: '192.168.1.1' }), port(2, { ip: '203.0.113.2', nat })],
      }),
      device({ id: 'internet', label: 'Internet', type: 'Cloud' }),
      device({
        id: 'isp',
        label: 'R-ISP',
        type: 'Router',
        ports: [port(1, { ip: '203.0.113.1' }), port(2, ispRoutes ? { ip: '198.51.100.1' } : {})],
      }),
      host('srv', '198.51.100.10', '198.51.100.1', { label: 'Srv', type: 'Server' }),
    ],
    [
      link('pc1', 'edge', { sourceNic: 'nic-1', targetPort: 1 }),
      ...wan,
      link('isp', 'srv', { sourcePort: 2, targetNic: 'nic-1' }),
    ]
  );
}

/**
 * Client ─ R-ISP ─ Internet ─ FW ─ R-in ─ Server: FW translates (NAT on port
 * 1) and publishes the server at 203.0.113.2 (a port forward of everything
 * to 10.0.1.10). Without the Internet symbol, R-ISP is cabled straight to FW.
 *
 *   198.51.100.0/24 | 203.0.113.0/24 | 10.0.0.0/24 | 10.0.1.0/24
 */
function published(
  options: { internet?: boolean; fw?: Partial<NetworkDevice>; isp?: Partial<NetworkDevice> } = {}
): Topology {
  const { internet = true } = options;
  const wan = internet
    ? [link('isp', 'internet', { sourcePort: 2 }), link('internet', 'fw', { targetPort: 1 })]
    : [link('isp', 'fw', { sourcePort: 2, targetPort: 1 })];
  return topo(
    [
      host('client', '198.51.100.10', '198.51.100.1', { label: 'Client' }),
      device({
        id: 'isp',
        label: 'R-ISP',
        type: 'Router',
        ports: [port(1, { ip: '198.51.100.1' }), port(2, { ip: '203.0.113.1' })],
        ...options.isp,
      }),
      ...(internet ? [device({ id: 'internet', label: 'Internet', type: 'Cloud' })] : []),
      device({
        id: 'fw',
        label: 'FW',
        type: 'Router',
        gateway: '203.0.113.1',
        routes: [route('10.0.1.0/24', '10.0.0.2')],
        ports: [port(1, { ip: '203.0.113.2', nat: true }), port(2, { ip: '10.0.0.1' })],
        portForwards: [forward('any', 1, '10.0.1.10')],
        ...options.fw,
      }),
      device({
        id: 'rin',
        label: 'R-in',
        type: 'Router',
        gateway: '10.0.0.1',
        ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '10.0.1.1' })],
      }),
      host('srv', '10.0.1.10', '10.0.1.1', { label: 'Server', type: 'Server' }),
    ],
    [
      link('client', 'isp', { sourceNic: 'nic-1', targetPort: 1 }),
      ...wan,
      link('fw', 'rin', { sourcePort: 2, targetPort: 1 }),
      link('rin', 'srv', { sourcePort: 2, targetNic: 'nic-1' }),
    ]
  );
}

/** A ping from the client to the server, at the address FW publishes it at */
const pingPublished = (t: Topology) => planAndEvaluateFlow('ping', 'client', 'srv', t, { targetIp: '203.0.113.2' });

/**
 * published(), with a second way out of FW: port 3 (192.0.2.2, no NAT) leads
 * to R-ISP2 (192.0.2.1 | 198.51.100.2), across Internet 2 unless told not to,
 * and so back onto the client's network, where SW-C joins the client, R-ISP
 * and R-ISP2. FW sends what goes to the client that way: requests come in by
 * port 1, what answers them leaves by port 3.
 */
function twoWaysOut(options: { internet2?: boolean } = {}): Topology {
  const { internet2 = true } = options;
  const t = published({
    fw: {
      routes: [route('10.0.1.0/24', '10.0.0.2'), route('198.51.100.0/24', '192.0.2.1')],
      ports: [port(1, { ip: '203.0.113.2', nat: true }), port(2, { ip: '10.0.0.1' }), port(3, { ip: '192.0.2.2' })],
    },
  });
  const out = internet2
    ? [link('fw', 'internet2', { sourcePort: 3 }), link('internet2', 'isp2', { targetPort: 1 })]
    : [link('fw', 'isp2', { sourcePort: 3, targetPort: 1 })];
  return topo(
    [
      ...t.devices,
      ...(internet2 ? [device({ id: 'internet2', label: 'Internet 2', type: 'Cloud' })] : []),
      device({
        id: 'isp2',
        label: 'R-ISP2',
        type: 'Router',
        ports: [port(1, { ip: '192.0.2.1' }), port(2, { ip: '198.51.100.2' })],
      }),
      switchWith('swc', [port(1), port(2), port(3)], { label: 'SW-C' }),
    ],
    [
      ...t.connections.filter(connection => connection.id !== 'client--isp'),
      link('client', 'swc', { sourceNic: 'nic-1', targetPort: 1 }),
      link('isp', 'swc', { sourcePort: 1, targetPort: 2 }),
      link('isp2', 'swc', { sourcePort: 2, targetPort: 3 }),
      ...out,
    ]
  );
}

describe('NAT on the way of the error', () => {
  it('from a router behind a port forward, is translated by the device that forwards', () => {
    const t = cut(published(), 'rin--srv');
    const flow = pingPublished(t);
    expect(flow.failureReason).toBe('request: link R-in–Server is down');
    // the error is sent from R-in's own address…
    expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'rin', address: '10.0.0.2', leg: 0 });
    const trip = flow.icmp?.trace;
    expect(trip?.verdict).toBe('success');
    expect(ids(trip)).toEqual(['rin', 'fw', 'internet', 'isp', 'client']);
    // …and leaves FW with the address FW publishes the server at
    expect(trip?.hops[1].note).toContain('NAT: source 10.0.0.2 → 203.0.113.2 (ICMP error about a translated flow)');
    expect(trip?.seenSourceIp).toBe('203.0.113.2');
    // the client sees it come from there, as a real host does
    expect(senderView(flow, t)).toEqual({
      kind: 'icmp',
      icmp: 'net-unreachable',
      deviceId: 'rin',
      address: '203.0.113.2',
    });
  });

  it('from a router behind a port forward, is translated whatever way it leaves the device that forwards', () => {
    // (the reply leaves FW by port 3, with the address the client sent to)
    const intact = pingPublished(twoWaysOut());
    expect(intact.verdict).toBe('success');
    expect(ids(intact.legs[1].trace)).toEqual(['srv', 'rin', 'fw', 'internet2', 'isp2', 'swc', 'client']);
    expect(intact.legs[1].trace.seenSourceIp).toBe('203.0.113.2');
    for (const internet2 of [true, false]) {
      const t = cut(twoWaysOut({ internet2 }), 'rin--srv');
      const flow = pingPublished(t);
      expect(flow.failureReason).toBe('request: link R-in–Server is down');
      expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'rin', address: '10.0.0.2', leg: 0 });
      const trip = flow.icmp?.trace;
      expect(trip?.verdict).toBe('success');
      expect(ids(trip)).toEqual(['rin', 'fw', ...(internet2 ? ['internet2'] : []), 'isp2', 'swc', 'client']);
      expect(trip?.hops[1].note).toContain('NAT: source 10.0.0.2 → 203.0.113.2 (ICMP error about a translated flow)');
      expect(trip?.seenSourceIp).toBe('203.0.113.2');
      expect(senderView(flow, t)).toEqual({
        kind: 'icmp',
        icmp: 'net-unreachable',
        deviceId: 'rin',
        address: '203.0.113.2',
      });
    }
  });

  it('from a router behind a port forward, to a sender inside that aims at the published address, is translated too', () => {
    // PC-in sits behind FW too, and pings the server at its public address (hairpin)
    const base = published({
      fw: { ports: [port(1, { ip: '203.0.113.2', nat: true }), port(2, { ip: '10.0.0.1' }), port(4, { ip: '10.0.2.1' })] },
    });
    const inside = topo(
      [...base.devices, host('pcin', '10.0.2.10', '10.0.2.1', { label: 'PC-in' })],
      [...base.connections, link('fw', 'pcin', { sourcePort: 4, targetNic: 'nic-1' })]
    );
    const t = cut(inside, 'rin--srv');
    const flow = planAndEvaluateFlow('ping', 'pcin', 'srv', t, { targetIp: '203.0.113.2' });
    expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'rin', address: '10.0.0.2' });
    expect(ids(flow.icmp?.trace)).toEqual(['rin', 'fw', 'pcin']);
    expect(flow.icmp?.trace.seenSourceIp).toBe('203.0.113.2');
    expect(senderView(flow, t)).toEqual({ kind: 'icmp', icmp: 'net-unreachable', deviceId: 'rin', address: '203.0.113.2' });
  });

  it('translates it back to the sender behind it', () => {
    const t = edge();
    const flow = planAndEvaluateFlow('ping', 'pc1', 'srv', t);
    expect(flow.failureReason).toBe('request: R-ISP has no route to 198.51.100.10');
    expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'isp', address: '203.0.113.1' });
    const trip = flow.icmp?.trace;
    expect(trip?.targetIp).toBe('203.0.113.2');
    expect(trip?.verdict).toBe('success');
    expect(ids(trip)).toEqual(['isp', 'internet', 'edge', 'pc1']);
    expect(trip?.hops[2].note).toContain('NAT: destination 203.0.113.2 → 192.168.1.10 (reply to a translated flow)');
    // (going in, its source stays the router's own)
    expect(trip?.seenSourceIp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({
      kind: 'icmp',
      icmp: 'net-unreachable',
      deviceId: 'isp',
      address: '203.0.113.1',
    });
  });

  it('from the router that translated the packet itself, goes to the address it saw before translating', () => {
    // R-Edge's gateway is an address nobody has: it drops the packet it just translated
    const t = edge({ edgeGateway: '203.0.113.9', internet: false });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'srv', t);
    expect(flow.failureReason).toBe(
      'request: R-Edge uses gateway 203.0.113.9, but R-ISP port 1 on its network is 203.0.113.1'
    );
    expect(flow.legs[0].trace.seenSourceIp).toBe('203.0.113.2');
    expect(flow.icmp).toMatchObject({ kind: 'host-unreachable', deviceId: 'edge', address: '192.168.1.1' });
    expect(flow.icmp?.trace.targetIp).toBe('192.168.1.10');
    expect(ids(flow.icmp?.trace)).toEqual(['edge', 'pc1']);
  });
});

describe('the error about a dropped reply, through a port forward', () => {
  it('from the device that forwards goes to the server, the source it saw before its own NAT', () => {
    // FW's gateway is an address nobody has: the reply is dropped at FW, already translated
    const t = published({ internet: false, fw: { gateway: '203.0.113.9' } });
    const flow = pingPublished(t);
    expect(flow.failureReason).toBe(
      'reply: FW uses gateway 203.0.113.9, but R-ISP port 2 on its network is 203.0.113.1'
    );
    expect(flow.icmp).toMatchObject({ kind: 'host-unreachable', deviceId: 'fw', address: '10.0.0.1', leg: 1, toId: 'srv' });
    expect(flow.icmp?.trace.targetIp).toBe('10.0.1.10');
    expect(flow.icmp?.trace.verdict).toBe('success');
    expect(icmpAnimation(flow).path).toEqual(['fw', 'rin', 'srv']);
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });

  it('from a router beyond it is sent on to the server by the device that forwards', () => {
    // R-ISP's network on the client's side is a /30 that does not hold the client: no way back
    const isp = { ports: [port(1, { ip: '198.51.100.1', subnet: '255.255.255.252' }), port(2, { ip: '203.0.113.1' })] };
    const t = published({ isp });
    const flow = pingPublished(t);
    expect(flow.failureReason).toBe('reply: R-ISP has no route to 198.51.100.10');
    expect(flow.icmp).toMatchObject({ kind: 'net-unreachable', deviceId: 'isp', address: '203.0.113.1', leg: 1, toId: 'srv' });
    const trip = flow.icmp?.trace;
    expect(trip?.verdict).toBe('success');
    expect(ids(trip)).toEqual(['isp', 'internet', 'fw', 'rin', 'srv']);
    expect(trip?.hops[2].note).toContain('NAT: destination 203.0.113.2 → 10.0.1.10 (reply to a translated flow)');
  });

  it('has come back only where its way ends at the device it is for', () => {
    const t = cut(routed(), 'sw1--pc2');
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(senderView(flow, t).kind).toBe('icmp');
    // a way delivered short of the sender, at a device that took the address for its own
    const icmp = flow.icmp!;
    const short = { ...flow, icmp: { ...icmp, trace: { ...icmp.trace, hops: icmp.trace.hops.slice(0, -1) } } };
    expect(senderView(short, t)).toEqual({ kind: 'timeout' });
  });
});

describe('what the sender of a ping sees', () => {
  it('the reply', () => {
    const t = routed();
    expect(senderView(planAndEvaluateFlow('ping', 'pc1', 'pc2', t), t)).toEqual({ kind: 'reply' });
  });

  it('the error from the router, when it comes back', () => {
    const t = cut(routed(), 'sw1--pc2');
    expect(senderView(planAndEvaluateFlow('ping', 'pc1', 'pc2', t), t)).toEqual({
      kind: 'icmp',
      icmp: 'host-unreachable',
      deviceId: 'r2',
      address: '10.0.0.2',
    });
  });

  it('a time out where a firewall drops the request', () => {
    const t = routed({ r2: { type: 'Firewall', label: 'FW', firewallRules: [rule('deny', 'ping', 'any', 'any')] } });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.verdict).toBe('blocked');
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });

  it('a time out where the Internet refuses a private address', () => {
    const t = edge({ nat: false });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'srv', t);
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'timeout' });
  });

  it('nothing to add where the request never leaves its network', () => {
    // no gateway
    const alone = chain();
    alone.devices[0] = host('pc1', '192.168.10.11', '', { label: 'PC-1' });
    expect(senderView(planAndEvaluateFlow('ping', 'pc1', 'pc2', alone), alone)).toEqual({ kind: 'local' });
    // a gateway nobody has
    const wrong = chain();
    wrong.devices[0] = host('pc1', '192.168.10.11', '192.168.10.99', { label: 'PC-1' });
    expect(senderView(planAndEvaluateFlow('ping', 'pc1', 'pc2', wrong), wrong)).toEqual({ kind: 'local' });
    // its own cable is cut
    const t = cut(routed(), 'sw1--pc2');
    expect(senderView(planAndEvaluateFlow('ping', 'pc2', 'pc1', t), t)).toEqual({ kind: 'local' });
    // a router pinging with no route of its own
    expect(senderView(planAndEvaluateFlow('ping', 'r1', 'pc2', chain()), chain())).toEqual({ kind: 'local' });
  });

  it('nothing to add where the router it hands the packet to refuses it at its interface, as when that router is down', () => {
    // PC-1 is cabled straight into port 1 of R1, which is switched off
    const t = routed({ r1: { ports: [port(1, { ip: '192.168.10.1', enabled: false }), port(2, { ip: '10.0.0.1' })] } });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.failureReason).toBe('request: port 1 on R1 is disabled');
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, t)).toEqual({ kind: 'local' });
    expect(droppedAtHome(flow.legs[0].trace, t)).toBe(true);

    const down = withFailures(routed(), { devices: ['r1'], connections: [] });
    expect(senderView(planAndEvaluateFlow('ping', 'pc1', 'pc2', down), down)).toEqual({ kind: 'local' });
  });

  it('nothing to add where the sender looks for the address on its own network and a router is in the way', () => {
    // PC-1 is 192.168.10.11/16: it takes PC-2 (192.168.30.11) for a neighbour and
    // looks for it right there, but R1 does not pass traffic within one network.
    // A real computer finds out by itself: nobody answers its ARP
    const wide = chain();
    wide.devices[0] = host('pc1', '192.168.10.11', '192.168.10.1', {
      label: 'PC-1',
      nics: [nic({ ip: '192.168.10.11', subnet: '255.255.0.0', gateway: '192.168.10.1' })],
    });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', wide);
    expect(flow.failureReason).toContain('a router does not pass traffic within one network');
    expect(flow.icmp).toBeUndefined();
    expect(senderView(flow, wide)).toEqual({ kind: 'local' });
    expect(droppedAtHome(flow.legs[0].trace, wide)).toBe(true);
  });

  it('a router further on that refuses the packet at its interface: the router before says so', () => {
    // R1 hands it to R2, whose port 1 is switched off: R1's way out is down
    const t = routed({ r2: { ports: [port(1, { ip: '10.0.0.2', enabled: false }), port(2, { ip: '192.168.30.1' }), port(3)] } });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.failureReason).toBe('request: port 1 on R2 is disabled');
    expect(senderView(flow, t)).toEqual({ kind: 'icmp', icmp: 'net-unreachable', deviceId: 'r1', address: '192.168.10.1' });
  });

  it('nothing to add for an error of the question itself', () => {
    const t = chain();
    t.devices[4] = host('pc2', '', '', { label: 'PC-2' });
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.verdict).toBe('error');
    expect(senderView(flow, t)).toEqual({ kind: 'local' });
    const apart = topo([host('a', '10.0.0.1'), host('b', '10.0.0.2')]);
    expect(senderView(planAndEvaluateFlow('ping', 'a', 'b', apart), apart)).toEqual({ kind: 'local' });
  });

  it('droppedAtHome: before any router, or at the sender', () => {
    const t = cut(routed(), 'sw1--pc2');
    expect(droppedAtHome(traceRoute('pc2', 'pc1', t), t)).toBe(true);
    expect(droppedAtHome(traceRoute('pc1', 'pc2', t), t)).toBe(false);
    expect(droppedAtHome(traceRoute('pc1', 'pc2', routed()), routed())).toBe(false);
  });
});

describe('icmpAnimation', () => {
  it('is the way of the error, from the router to the sender, with its cables', () => {
    const t = cut(routed(), 'sw1--pc2');
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(icmpAnimation(flow)).toEqual({ path: ['r2', 'r1', 'pc1'], links: ['r1--r2', 'pc1--r1'] });
  });

  it('is empty without an error', () => {
    expect(icmpAnimation(planAndEvaluateFlow('ping', 'pc1', 'pc2', routed()))).toEqual({ path: [], links: [] });
  });

  it('icmpTrip is undefined for a packet nobody reports', () => {
    expect(icmpTrip(traceRoute('pc1', 'pc2', routed()), 'pc1', routed())).toBeUndefined();
  });
});

describe('a card on DHCP behind the router', () => {
  it('gets the error at the address it was leased', () => {
    const t = chain();
    t.devices[0] = device({ id: 'pc1', label: 'PC-1', nics: [nic({ dhcp: true, subnet: '' })] });
    t.devices[1] = {
      ...t.devices[1],
      ports: [port(1, { ip: '192.168.10.1', dhcpServer: { start: '192.168.10.100', end: '192.168.10.110' } }), port(2, { ip: '10.0.0.1' })],
    };
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(flow.icmp?.trace.targetIp).toBe('192.168.10.100');
    expect(senderView(flow, t)).toEqual({ kind: 'icmp', icmp: 'net-unreachable', deviceId: 'r1', address: '192.168.10.1' });
  });
});
