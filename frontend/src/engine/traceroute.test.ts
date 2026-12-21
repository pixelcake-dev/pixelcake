/**
 * Traceroute: the routers a ping crosses, found with probes of a growing
 * time to live; where it stops, and why.
 *
 *   PC-1 ─ R1 ─ R2 ─ SW-1 ─ PC-2       192.168.10.0/24 | 10.0.0.0/24 | 192.168.30.0/24
 *                 └ PC-3               on port 3 of R2, which has no address (192.168.99.11)
 */

import { describe, it, expect } from 'vitest';
import { device, forward, host, link, nic, port, route, rule, switchWith, topo } from '@/test/networkFixtures';
import type { NetworkDevice } from '@/types';
import { withFailures } from './failures';
import { planAndEvaluateFlow } from './flows';
import { roundTripMs } from './latency';
import { traceRoute } from './trace';
import { TRACEROUTE_MAX_HOPS, traceroute } from './traceroute';
import type { TracerouteHop } from './traceroute';
import type { Topology } from './types';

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
        ports: [port(1, { ip: '192.168.10.1' }), port(2, { ip: '10.0.0.1' })],
        ...options.r1,
      }),
      device({
        id: 'r2',
        label: 'R2',
        type: 'Router',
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

const routed = (more: { r1?: Partial<NetworkDevice>; r2?: Partial<NetworkDevice> } = {}) =>
  chain({ r1: { routes: [TO_SERVERS], ...more.r1 }, r2: { routes: [TO_OFFICES], ...more.r2 } });

/** The hops without their times: `1 R1 192.168.10.1`, `2 *`, `3 Internet`, `4 PC-2 192.168.30.11 (destination)` */
function listed(hops: TracerouteHop[]): string[] {
  return hops.map(hop => {
    switch (hop.kind) {
      case 'silent':
        return `${hop.ttl} *`;
      case 'internet':
        return `${hop.ttl} internet`;
      case 'destination':
        return `${hop.ttl} ${hop.deviceId} ${hop.address} (destination)`;
      case 'router':
        return `${hop.ttl} ${hop.deviceId} ${hop.address}${hop.mark ? ` ${hop.mark}` : ''}`;
    }
  });
}

describe('traceroute to a destination that answers', () => {
  it('lists every router, from the interface the probe came in by, then the destination', () => {
    const result = traceroute(routed(), 'pc1', 'pc2');
    expect(result.verdict).toBe('success');
    expect(result.targetIp).toBe('192.168.30.11');
    expect(result.sourceIp).toBe('192.168.10.11');
    expect(listed(result.hops)).toEqual([
      '1 r1 192.168.10.1',
      '2 r2 10.0.0.2',
      '3 pc2 192.168.30.11 (destination)',
    ]);
    expect(result.stopReason).toBeUndefined();
    expect(result.loop).toBeUndefined();
  });

  it('times each hop: the probe there, the answer back, the sender; the destination as a ping', () => {
    const t = routed();
    const [first, second, last] = traceroute(t, 'pc1', 'pc2').hops;
    // R1: no device crossed either way, the sender's 0.1 ms
    expect(first.ms).toBeCloseTo(0.1, 6);
    // R2: R1 there (0.1) and back (0.1), the sender
    expect(second.ms).toBeCloseTo(0.3, 6);
    const ping = planAndEvaluateFlow('ping', 'pc1', 'pc2', t);
    expect(last.ms).toBeCloseTo(roundTripMs(ping.legs[0].trace, ping.legs[1].trace, t), 6);
  });

  it('a destination on the sender\'s own network is the first hop', () => {
    const t = routed();
    t.devices.push(host('pc4', '192.168.30.12', '192.168.30.1', { label: 'PC-4' }));
    t.devices[3] = switchWith('sw1', [port(1), port(2), port(3)], { label: 'SW-1' });
    t.connections.push(link('sw1', 'pc4', { sourcePort: 3, targetNic: 'nic-1' }));
    expect(listed(traceroute(t, 'pc2', 'pc4').hops)).toEqual(['1 pc4 192.168.30.12 (destination)']);
  });

  it('a device asked about itself answers at once, as a ping of itself does', () => {
    const result = traceroute(routed(), 'pc1', 'pc1');
    expect(result.verdict).toBe('success');
    expect(listed(result.hops)).toEqual(['1 pc1 192.168.10.11 (destination)']);
    expect(result.hops[0].ms).toBeCloseTo(0.1, 6);
  });

  it('animates the probe that went farthest, as a trace', () => {
    const t = routed();
    const result = traceroute(t, 'pc1', 'pc2');
    const trace = traceRoute('pc1', 'pc2', t);
    expect(result.animationPath).toEqual(trace.hops.map(hop => hop.deviceId));
    expect(result.animationLinks).toEqual(['pc1--r1', 'r1--r2', 'r2--sw1', 'sw1--pc2']);
  });
});

describe('traceroute that stops at a router that says why', () => {
  it('!N: no route', () => {
    const result = traceroute(chain({ r1: { gateway: '10.0.0.2' }, r2: { routes: [TO_OFFICES] } }), 'pc1', 'pc3');
    expect(result.verdict).toBe('blocked');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 r2 10.0.0.2 !N']);
    expect(result.stopReason).toBe('R2 has no route to 192.168.99.11');
  });

  it('!H: nobody takes the packet on the network the router sent it to', () => {
    const t = withFailures(routed(), { devices: [], connections: ['sw1--pc2'] });
    const result = traceroute(t, 'pc1', 'pc2');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 r2 10.0.0.2 !H']);
    expect(result.stopReason).toBe('link SW-1–PC-2 is down');
    // the time of the probe to R2, not to where it was dropped
    expect(result.hops[1].ms).toBeCloseTo(0.3, 6);
    expect(result.animationPath).toEqual(['pc1', 'r1', 'r2', 'sw1']);
  });

  it('a router whose answer does not come back is a hop with no answer', () => {
    // R2 has no route back to PC-1: its answers get lost, PC-2's reply too
    const result = traceroute(chain({ r1: { routes: [TO_SERVERS] } }), 'pc1', 'pc2');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 *', '3 *']);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toBe('reply: R2 has no route to 192.168.10.11');

    const lost = withFailures(chain({ r1: { routes: [TO_SERVERS] } }), { devices: [], connections: ['sw1--pc2'] });
    expect(listed(traceroute(lost, 'pc1', 'pc2').hops)).toEqual(['1 r1 192.168.10.1', '2 *']);
  });
});

describe('traceroute dropped where nobody says so', () => {
  it('a firewall rule: one hop with no answer, then it stops with the reason', () => {
    const t = routed({ r2: { type: 'Firewall', label: 'FW', firewallRules: [rule('deny', 'ping', 'any', 'any')] } });
    const result = traceroute(t, 'pc1', 'pc2');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 *']);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toBe(traceRoute('pc1', 'pc2', t).failureReason);
    expect(result.animationPath).toEqual(['pc1', 'r1', 'r2']);
  });

  it('a firewall without addresses on the way: the router before it answers, then nothing', () => {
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
    const result = traceroute(t, 'pc1', 'pc2');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 r2 10.0.0.2', '3 *']);
    expect(result.stopReason).toBe('firewall policy on FW-T: untrust → trust denied');
  });

  it('before any router: no hop at all', () => {
    const t = routed();
    t.devices[0] = host('pc1', '192.168.10.11', '', { label: 'PC-1' });
    const result = traceroute(t, 'pc1', 'pc2');
    expect(result.hops).toEqual([]);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toBe('no default gateway configured on PC-1');
  });

  it('a gateway that refuses the probe at its own interface: no hop at all, as when it is down', () => {
    const t = routed({ r1: { ports: [port(1, { ip: '192.168.10.1', enabled: false }), port(2, { ip: '10.0.0.1' })] } });
    const result = traceroute(t, 'pc1', 'pc2');
    expect(result.hops).toEqual([]);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toBe('port 1 on R1 is disabled');
  });

  it('a destination taken for a neighbour, with a router in the way: no hop at all, as when nobody answers its ARP', () => {
    // PC-1 is 192.168.10.11/16: it looks for PC-2 (192.168.30.11) on its own network
    const t = routed();
    t.devices[0] = host('pc1', '192.168.10.11', '192.168.10.1', {
      label: 'PC-1',
      nics: [nic({ ip: '192.168.10.11', subnet: '255.255.0.0', gateway: '192.168.10.1' })],
    });
    const result = traceroute(t, 'pc1', 'pc2');
    expect(result.hops).toEqual([]);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toContain('a router does not pass traffic within one network');
  });
});

describe('traceroute across the Internet', () => {
  /** PC-1 ─ R-Edge (NAT) ─ Internet ─ R-ISP ─ Srv */
  function edge(nat = true): Topology {
    return topo(
      [
        host('pc1', '192.168.1.10', '192.168.1.1', { label: 'PC-1' }),
        device({
          id: 'edge',
          label: 'R-Edge',
          type: 'Router',
          gateway: '203.0.113.1',
          ports: [port(1, { ip: '192.168.1.1' }), port(2, { ip: '203.0.113.2', nat })],
        }),
        device({ id: 'internet', label: 'Internet', type: 'Cloud' }),
        device({
          id: 'isp',
          label: 'R-ISP',
          type: 'Router',
          ports: [port(1, { ip: '203.0.113.1' }), port(2, { ip: '198.51.100.1' })],
        }),
        host('srv', '198.51.100.10', '198.51.100.1', { label: 'Srv', type: 'Server' }),
      ],
      [
        link('pc1', 'edge', { sourceNic: 'nic-1', targetPort: 1 }),
        link('edge', 'internet', { sourcePort: 2 }),
        link('internet', 'isp', { targetPort: 1 }),
        link('isp', 'srv', { sourcePort: 2, targetNic: 'nic-1' }),
      ]
    );
  }

  it('the Internet symbol is one hop, with no address and no time', () => {
    const result = traceroute(edge(), 'pc1', 'srv');
    expect(result.verdict).toBe('success');
    expect(listed(result.hops)).toEqual([
      '1 edge 192.168.1.1',
      '2 internet',
      '3 isp 203.0.113.1',
      '4 srv 198.51.100.10 (destination)',
    ]);
    expect(result.hops[1].ms).toBeUndefined();
    expect(result.hops[1].address).toBeUndefined();
    // R-ISP's answer crosses the Internet back (10 ms each way) and is translated by R-Edge
    expect(result.hops[2].ms).toBeCloseTo(20 + 0.1 + 0.1 + 0.1, 6);
  });

  it('a private address the Internet refuses: the router before answers, then nothing', () => {
    const result = traceroute(edge(false), 'pc1', 'srv');
    expect(listed(result.hops)).toEqual(['1 edge 192.168.1.1', '2 *']);
    expect(result.stopReason).toMatch(/^Internet does not carry private addresses: 192\.168\.1\.10/);
  });

  /**
   * Client ─ R-ISP ─ Internet ─ FW (publishes 10.0.1.10 at 203.0.113.2) ─ R-in ─ Server.
   * With `second`, FW has another way out, which what goes to the client
   * takes: port 3 (192.0.2.2, no NAT) to R-ISP2 (192.0.2.1 | 198.51.100.2),
   * across Internet 2 or by a cable, back onto the client's network, where
   * SW-C joins the client, R-ISP and R-ISP2
   */
  function published(second?: 'internet' | 'cable'): Topology {
    const wayOut = second
      ? {
          routes: [route('10.0.1.0/24', '10.0.0.2'), route('198.51.100.0/24', '192.0.2.1')],
          ports: [port(1, { ip: '203.0.113.2', nat: true }), port(2, { ip: '10.0.0.1' }), port(3, { ip: '192.0.2.2' })],
        }
      : {
          routes: [route('10.0.1.0/24', '10.0.0.2')],
          ports: [port(1, { ip: '203.0.113.2', nat: true }), port(2, { ip: '10.0.0.1' })],
        };
    const client = second
      ? [
          link('client', 'swc', { sourceNic: 'nic-1', targetPort: 1 }),
          link('isp', 'swc', { sourcePort: 1, targetPort: 2 }),
          link('isp2', 'swc', { sourcePort: 2, targetPort: 3 }),
          ...(second === 'internet'
            ? [link('fw', 'internet2', { sourcePort: 3 }), link('internet2', 'isp2', { targetPort: 1 })]
            : [link('fw', 'isp2', { sourcePort: 3, targetPort: 1 })]),
        ]
      : [link('client', 'isp', { sourceNic: 'nic-1', targetPort: 1 })];
    return topo(
      [
        host('client', '198.51.100.10', '198.51.100.1', { label: 'Client' }),
        device({
          id: 'isp',
          label: 'R-ISP',
          type: 'Router',
          ports: [port(1, { ip: '198.51.100.1' }), port(2, { ip: '203.0.113.1' })],
        }),
        device({ id: 'internet', label: 'Internet', type: 'Cloud' }),
        device({
          id: 'fw',
          label: 'FW',
          type: 'Router',
          gateway: '203.0.113.1',
          portForwards: [forward('any', 1, '10.0.1.10')],
          ...wayOut,
        }),
        device({
          id: 'rin',
          label: 'R-in',
          type: 'Router',
          gateway: '10.0.0.1',
          ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '10.0.1.1' })],
        }),
        host('srv', '10.0.1.10', '10.0.1.1', { label: 'Server', type: 'Server' }),
        ...(second
          ? [
              device({
                id: 'isp2',
                label: 'R-ISP2',
                type: 'Router',
                ports: [port(1, { ip: '192.0.2.1' }), port(2, { ip: '198.51.100.2' })],
              }),
              switchWith('swc', [port(1), port(2), port(3)], { label: 'SW-C' }),
            ]
          : []),
        ...(second === 'internet' ? [device({ id: 'internet2', label: 'Internet 2', type: 'Cloud' })] : []),
      ],
      [
        ...client,
        link('isp', 'internet', { sourcePort: 2 }),
        link('internet', 'fw', { targetPort: 1 }),
        link('fw', 'rin', { sourcePort: 2, targetPort: 1 }),
        link('rin', 'srv', { sourcePort: 2, targetNic: 'nic-1' }),
      ]
    );
  }

  it('a router behind a port forward answers, translated by the device that forwards', () => {
    const result = traceroute(published(), 'client', 'srv', { targetIp: '203.0.113.2' });
    expect(result.verdict).toBe('success');
    // R-in's answer leaves FW from the address the client sent its probes to
    expect(listed(result.hops)).toEqual([
      '1 isp 198.51.100.1',
      '2 internet',
      '3 fw 203.0.113.2',
      '4 rin 203.0.113.2',
      '5 srv 203.0.113.2 (destination)',
    ]);
    expect(result.hops[3].ms).toBeDefined();
  });

  it('a router behind a port forward answers translated, whatever way its answer leaves the device that forwards', () => {
    const result = traceroute(published('internet'), 'client', 'srv', { targetIp: '203.0.113.2' });
    expect(result.verdict).toBe('success');
    expect(listed(result.hops)).toEqual([
      '1 isp 198.51.100.1',
      '2 internet',
      '3 fw 203.0.113.2',
      '4 rin 203.0.113.2',
      '5 srv 203.0.113.2 (destination)',
    ]);
    // R-in cannot reach the server: it says so, from the published address too
    const t = withFailures(published('cable'), { devices: [], connections: ['rin--srv'] });
    const stopped = traceroute(t, 'client', 'srv', { targetIp: '203.0.113.2' });
    expect(listed(stopped.hops)).toEqual(['1 isp 198.51.100.1', '2 internet', '3 fw 203.0.113.2', '4 rin 203.0.113.2 !N']);
    expect(stopped.stopReason).toBe('link R-in–Server is down');
  });
});

describe('traceroute in a routing loop', () => {
  const loop = (back: boolean) =>
    chain({
      r1: { gateway: '10.0.0.2' },
      r2: { routes: [route('192.168.99.0/24', '10.0.0.1'), ...(back ? [TO_OFFICES] : [])] },
    });

  it('lists the routers of the loop until each has answered twice', () => {
    const result = traceroute(loop(true), 'pc1', 'pc3');
    expect(listed(result.hops)).toEqual([
      '1 r1 192.168.10.1',
      '2 r2 10.0.0.2',
      // R1 again, now reached from R2
      '3 r1 10.0.0.1',
      '4 r2 10.0.0.2',
    ]);
    expect(result.loop).toBe(true);
    expect(result.verdict).toBe('blocked');
    expect(result.stopReason).toBe('routing loop: the packet comes back to R1');
    expect(result.animationPath).toEqual(['pc1', 'r1', 'r2', 'r1', 'r2']);
  });

  it('from a router of the loop: its own probe runs out on it, and it answers from where the probe came back', () => {
    const fromR1 = traceroute(loop(true), 'r1', 'pc3');
    expect(listed(fromR1.hops)).toEqual(['1 r2 10.0.0.2', '2 r1 10.0.0.1', '3 r2 10.0.0.2', '4 r1 10.0.0.1']);
    expect(fromR1.loop).toBe(true);
    expect(fromR1.verdict).toBe('blocked');
    expect(fromR1.stopReason).toBe('routing loop: the packet comes back to R1');
    expect(fromR1.hops.every(hop => hop.ms !== undefined)).toBe(true);

    const fromR2 = traceroute(loop(true), 'r2', 'pc3');
    expect(listed(fromR2.hops)).toEqual(['1 r1 10.0.0.1', '2 r2 10.0.0.2', '3 r1 10.0.0.1', '4 r2 10.0.0.2']);
    expect(fromR2.loop).toBe(true);
    expect(fromR2.stopReason).toBe('routing loop: the packet comes back to R2');
  });

  it('a router of the loop whose answer is lost still counts', () => {
    const result = traceroute(loop(false), 'pc1', 'pc3');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 *', '3 r1 10.0.0.1', '4 *']);
    expect(result.loop).toBe(true);
  });

  it('stops at hop 30 when the loop is too long to see every router twice', () => {
    // a ring of 16 routers, each sending everything it does not know to the next
    const size = 16;
    const routers = Array.from({ length: size }, (_, i) =>
      device({
        id: `r${i}`,
        label: `R${i}`,
        type: 'Router',
        gateway: `10.0.${i}.2`,
        ports: [
          port(1, { ip: i === 0 ? '192.168.10.1' : `10.0.${i - 1}.2` }),
          port(2, { ip: `10.0.${i}.1` }),
          port(3, i === 0 ? { ip: `10.0.${size - 1}.2` } : {}),
        ],
      })
    );
    const t = topo(
      [host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }), ...routers, host('pc3', '192.168.99.11')],
      [
        link('pc1', 'r0', { sourceNic: 'nic-1', targetPort: 1 }),
        ...routers.map((_, i) =>
          link(`r${i}`, `r${(i + 1) % size}`, { sourcePort: 2, targetPort: i + 1 === size ? 3 : 1 })
        ),
        link('r5', 'pc3', { sourcePort: 3, targetNic: 'nic-1' }),
      ]
    );
    const result = traceroute(t, 'pc1', 'pc3');
    expect(result.hops).toHaveLength(TRACEROUTE_MAX_HOPS);
    expect(result.hops.map(hop => hop.deviceId)).toEqual(
      Array.from({ length: TRACEROUTE_MAX_HOPS }, (_, i) => `r${i % size}`)
    );
    expect(result.hops[size].address).toBe(`10.0.${size - 1}.2`);
    expect(result.loop).toBe(true);
    expect(result.stopReason).toBe('routing loop: the packet comes back to R0');
  });
});

describe('traceroute errors of the question', () => {
  it('are those of a ping: a device that does not exist, an address missing', () => {
    const ghost = traceroute(routed(), 'ghost', 'pc2');
    expect(ghost.verdict).toBe('error');
    expect(ghost.hops).toEqual([]);
    expect(ghost.stopReason).toBe('source device "ghost" not found');

    const t = routed();
    t.devices[4] = host('pc2', '', '', { label: 'PC-2' });
    const missing = traceroute(t, 'pc1', 'pc2');
    expect(missing.verdict).toBe('error');
    expect(missing.stopReason).toBe('PC-2 has no IP address configured');

    const apart = topo([host('a', '10.0.0.1'), host('b', '10.0.0.2')]);
    const away = traceroute(apart, 'a', 'b');
    expect(away.verdict).toBe('unreachable');
    expect(away.stopReason).toBe('no physical path between a and b');
  });

  it('aims at the address asked for, as a ping does', () => {
    const result = traceroute(routed(), 'pc1', 'r2', { targetIp: '10.0.0.2' });
    expect(result.targetIp).toBe('10.0.0.2');
    expect(listed(result.hops)).toEqual(['1 r1 192.168.10.1', '2 r2 10.0.0.2 (destination)']);
  });
});
