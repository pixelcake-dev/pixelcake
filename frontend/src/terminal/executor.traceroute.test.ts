/**
 * `traceroute`, and what a failed ping says it saw. The network is the one of
 * the documentation (documentation/fixtures/building-router-on-a-stick): PC-3
 * in VLAN 20, a router on a stick, Server-1 in VLAN 30, the Internet behind.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeCommand } from './executor';
import type { ExecutionResult } from './executor';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { setLanguage } from '@/i18n';
import { parseProjectFile } from '@/utils/projectFile';
import { createRedundancySample } from '@/utils/sampleRedundancy';
import { createPerimeterSample } from '@/utils/samplePerimeter';
import fixture from '../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const network = () => useNetworkStore.getState();

function loadFixture() {
  const parsed = parseProjectFile(fixture);
  if (!parsed.ok) throw new Error(parsed.error);
  const canvas = parsed.project.canvases[0];
  network().clearAllDevices();
  network().loadSample({
    devices: canvas.devices,
    connections: canvas.connections,
    settings: parsed.project.settings,
    areas: canvas.areas ?? [],
  });
}

/** What a command prints, in the order the window prints it */
function transcript(result: ExecutionResult): string[] {
  const live = result.liveTrace;
  return [
    ...result.lines.map((line) => line.text),
    ...(live ? [...live.hopLines, ...live.finalLines].map((line) => line.text) : []),
  ];
}

const say = (command: string) => transcript(executeCommand(command, { deviceLabel: null }));
const idOf = (label: string) => network().devices.find((d) => d.label === label)!.id;

beforeEach(() => {
  localStorage.clear();
  setLanguage('en');
  usePresentationStore.getState().exit();
  loadFixture();
});

describe('traceroute', () => {
  it('lists the routers on the way and the destination, with the time of each', () => {
    expect(say('traceroute Server-1 from PC-3')).toEqual([
      'Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:',
      '  1  R-1 (192.168.20.1)  0.12 ms',
      '  2  Server-1 (192.168.30.10)  0.44 ms',
      'Traceroute complete: destination reached.',
    ]);
  });

  it('is tracert too, and trace stays what it was', () => {
    expect(say('tracert Server-1 from PC-3')).toEqual(say('traceroute Server-1 from PC-3'));
    expect(say('trace Server-1 from PC-3')[0]).toBe('Tracing route to Server-1 (192.168.30.10) from PC-3:');
  });

  it('answers from the interface the probe came in by, sub-interfaces included', () => {
    expect(say('traceroute Server-1 from PC-1')[1]).toBe('  1  R-1 (192.168.10.1)  0.12 ms');
  });

  it('prints each hop when the probe gets there, not before', () => {
    const live = executeCommand('traceroute Server-1 from PC-3', { deviceLabel: null }).liveTrace!;
    // PC-3, SW-1, R-1, SW-1, Server-1
    expect(live.animationPath).toHaveLength(5);
    expect(live.hopLines).toHaveLength(2);
    expect(live.hopAt).toEqual([2, 4]);
    expect(live.outcome).toEqual({ arrives: true, deviceId: idOf('Server-1') });
  });

  it('lights the device where it stops, as ping does', () => {
    /** Where a command leaves its answer on the board */
    const outcome = (command: string) => {
      const result = executeCommand(command, { deviceLabel: null });
      return result.liveTrace ? result.liveTrace.outcome : result.outcome;
    };
    // !H: nobody answers for the address
    say('interface eth0 down on Server-1');
    expect(outcome('traceroute Server-1 from PC-3')).toEqual({ arrives: false, deviceId: idOf('Server-1') });
    expect(outcome('traceroute Server-1 from PC-3')).toEqual(outcome('ping Server-1 from PC-3'));
    // a packet that never leaves its network
    say('interface eth0 up on Server-1');
    say('interface eth0 gateway none on PC-3');
    expect(outcome('traceroute Server-1 from PC-3')).toEqual({ arrives: false, deviceId: idOf('PC-3') });
    // a probe dropped without a word: the * * * line
    network().clearAllDevices();
    network().loadSample(createPerimeterSample());
    const silent = outcome('traceroute Web-Public from Remote-PC');
    expect(silent).toMatchObject({ arrives: false });
    expect(silent).toEqual(outcome('ping Web-Public from Remote-PC'));
  });

  it('stops at a router that has no way on, with !N, and says why', () => {
    network().updateDevice(idOf('R-1'), { gateway: '10.9.9.9' });
    network().updateDevice(idOf('R-1'), {
      ports: network().devices.find((d) => d.label === 'R-1')!.ports!.map((p) =>
        p.id === 1 ? { ...p, subinterfaces: p.subinterfaces!.filter((s) => s.vlan !== 30) } : p
      ),
    });
    expect(say('traceroute Server-1 from PC-3')).toEqual([
      'Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:',
      '  1  R-1 (192.168.20.1)  0.12 ms !N',
      'Traceroute stopped: R-1 cannot use its default gateway 10.9.9.9: that address is on none of its networks',
    ]);
  });

  it('marks a host nobody answers for with !H', () => {
    say('interface eth0 down on Server-1');
    expect(say('traceroute Server-1 from PC-3')).toEqual([
      'Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:',
      '  1  R-1 (192.168.20.1)  0.12 ms !H',
      'Traceroute stopped: interface eth0 on Server-1 is disabled',
    ]);
  });

  it('prints no hop for a packet that never leaves, and says why', () => {
    say('interface eth0 gateway none on PC-3');
    expect(say('traceroute Server-1 from PC-3')).toEqual([
      'Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:',
      'Traceroute stopped: no default gateway configured on PC-3',
    ]);
  });

  it('says what it does not know as ping does', () => {
    expect(say('traceroute Nobody from PC-3')).toEqual(say('ping Nobody from PC-3'));
    expect(say('traceroute Server-1')[0]).toContain('specify a source');
  });

  it('keeps the Internet as one hop, with no address and no time', () => {
    useNetworkStore.getState().clearAllDevices();
    const site = createPerimeterSample();
    network().loadSample(site);
    expect(say('traceroute Remote-PC from PC-Office-1').filter((row) => !row.startsWith('  note'))).toEqual([
      'Traceroute to Remote-PC (203.0.113.50) from PC-Office-1, 30 hops max:',
      '  1  Router-Core (192.168.10.1)  0.12 ms',
      '  2  FW-Edge (10.0.0.2)  0.32 ms',
      '  3  Internet  (routers of the providers, not drawn)',
      '  4  Remote-PC (203.0.113.50)  40 ms',
      'Traceroute complete: destination reached.',
    ]);
  });

  it('prints one line of silence where a firewall drops the probe, and stops', () => {
    network().clearAllDevices();
    network().loadSample(createPerimeterSample());
    // the Internet does not carry a private address: nobody says so
    const rows = say('traceroute Web-Public from Remote-PC');
    expect(rows.slice(0, 3)).toEqual([
      'Traceroute to Web-Public (172.16.0.10) from Remote-PC, 30 hops max:',
      '  1  * * *',
      expect.stringMatching(/^ {4}no answer from here on: Internet does not carry private addresses/),
    ]);
    expect(rows[3]).toBe('    (a real traceroute keeps printing * * * up to hop 30)');
    expect(rows[4]).toMatch(/^Traceroute stopped: Internet does not carry private addresses/);
    expect(rows).toHaveLength(5);
  });

  it('lists the routers of a loop and says it is one', () => {
    network().clearAllDevices();
    network().loadSample(createRedundancySample());
    say('interface 1 ip none on R-HQ');
    say('add route 192.168.1.0/24 via 10.0.0.2 on R-HQ');
    expect(say('traceroute Srv-File from PC-Branch-1')).toEqual([
      'Traceroute to Srv-File (192.168.1.10) from PC-Branch-1, 30 hops max:',
      '  1  R-Branch (192.168.2.1)  0.12 ms',
      '  2  R-HQ (10.0.0.1)  1.1 ms',
      '  3  R-Branch (10.0.0.2)  1.1 ms',
      '  4  R-HQ (10.0.0.1)  2.1 ms',
      '  the packet goes round a loop: the same routers answer again and again',
      'Traceroute stopped: routing loop: the packet comes back to R-Branch',
    ]);
  });

  it('puts the hops of a loop on the stretches the probe went round', () => {
    network().clearAllDevices();
    network().loadSample(createRedundancySample());
    say('interface 1 ip none on R-HQ');
    say('add route 192.168.1.0/24 via 10.0.0.2 on R-HQ');
    const live = executeCommand('traceroute Srv-File from PC-Branch-1', { deviceLabel: null }).liveTrace!;
    const at = live.hopAt!;
    expect(at).toHaveLength(live.hopLines.length);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(at.at(-1)!).toBeLessThan(live.animationPath.length);
  });
});

describe('what the sender of a failed ping sees', () => {
  it('prints nothing more for a ping that works', () => {
    expect(say('ping Server-1 from PC-3')).toEqual([
      'Pinging Server-1 (192.168.30.10) from PC-3...',
      'Reply from 192.168.30.10: hops=5 time=0.44ms',
    ]);
  });

  it('net unreachable: the router that has no way on says so', () => {
    network().updateDevice(idOf('R-1'), { gateway: '10.9.9.9' });
    network().updateDevice(idOf('R-1'), {
      ports: network().devices.find((d) => d.label === 'R-1')!.ports!.map((p) =>
        p.id === 1 ? { ...p, subinterfaces: p.subinterfaces!.filter((s) => s.vlan !== 30) } : p
      ),
    });
    expect(say('ping Server-1 from PC-3')).toEqual([
      'Pinging Server-1 (192.168.30.10) from PC-3...',
      'Reply from 192.168.20.1: Destination net unreachable.',
      'Ping failed (blocked): request: R-1 cannot use its default gateway 10.9.9.9: that address is on none of its networks',
      '  dropped at: R-1',
    ]);
  });

  it('host unreachable: nobody has the address on the network of the router', () => {
    say('interface eth0 down on Server-1');
    const rows = say('ping Server-1 from PC-3');
    expect(rows[1]).toBe('Reply from 192.168.20.1: Destination host unreachable.');
    expect(rows[2]).toMatch(/^Ping failed \(blocked\)/);
  });

  it('a cut cable after the router is a net unreachable from it', () => {
    expect(usePresentationStore.getState().enter()).toBe(true);
    say('fail link R-1 to Internet');
    expect(say('ping Internet from PC-3').slice(0, 2)).toEqual([
      'Pinging Internet (203.0.113.1) from PC-3...',
      'Reply from 192.168.20.1: Destination net unreachable.',
    ]);
  });

  it('TTL expired in a routing loop, from the router where it ran out', () => {
    network().clearAllDevices();
    network().loadSample(createRedundancySample());
    say('interface 1 ip none on R-HQ');
    say('add route 192.168.1.0/24 via 10.0.0.2 on R-HQ');
    expect(say('ping Srv-File from PC-Branch-1').slice(0, 2)).toEqual([
      'Pinging Srv-File (192.168.1.10) from PC-Branch-1...',
      'Reply from 10.0.0.1: TTL expired in transit.',
    ]);
  });

  it('times out where a firewall drops without a word', () => {
    network().clearAllDevices();
    network().loadSample(createPerimeterSample());
    expect(say('ping Web-Public from Remote-PC').slice(0, 2)).toEqual([
      'Pinging Web-Public (172.16.0.10) from Remote-PC...',
      'Request timed out.',
    ]);
  });

  it('says nothing more of a packet that never left its own network', () => {
    say('interface eth0 gateway none on PC-3');
    expect(say('ping Server-1 from PC-3')).toEqual([
      'Pinging Server-1 (192.168.30.10) from PC-3...',
      'Ping failed (blocked): request: no default gateway configured on PC-3',
      '  dropped at: PC-3',
    ]);
  });
});
