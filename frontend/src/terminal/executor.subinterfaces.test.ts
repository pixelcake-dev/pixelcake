/**
 * Sub-interfaces and the native VLAN, from the terminal: the commands that
 * make and change them, and the `show` commands that list them. The network
 * is the one of the documentation (documentation/fixtures/building-router-on-a-stick).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeCommand } from './executor';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { setLanguage } from '@/i18n';
import { parseProjectFile } from '@/utils/projectFile';
import { firstInterfaceProblem } from '@/utils/interfaceProblems';
import { firstPoolProblem } from '@/utils/dhcpLabels';
import fixture from '../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const network = () => useNetworkStore.getState();
const device = (label: string) => network().devices.find((d) => d.label === label)!;
const say = (command: string, label: string | null = null) =>
  executeCommand(command, { deviceLabel: label }).lines.map((line) => line.text);
const subs = (label: string, portId = 1) => device(label).ports!.find((p) => p.id === portId)!.subinterfaces;

beforeEach(() => {
  localStorage.clear();
  setLanguage('en');
  usePresentationStore.getState().exit();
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
});

describe('the show commands list the sub-interfaces', () => {
  it('show interfaces: under their port, with the VLAN, and on the cable of the port', () => {
    expect(say('show interfaces of R-1')).toEqual([
      'IFACE      KIND   STATE   IP               VLAN       MODE-ZONE  LINK',
      '1          port   up      192.168.1.1      -          -          SW-1 (port 24)',
      '1.10       sub    up      192.168.10.1     10         -          via port 1',
      '1.20       sub    up      192.168.20.1     20         -          via port 1',
      '1.30       sub    up      192.168.30.1     30         -          via port 1',
      '2          port   up      203.0.113.2      -          -          Internet (eth0)',
      '3          port   up      -                -          -          -',
      '4          port   up      -                -          -          -',
    ]);
  });

  it('show ports: indented under their port', () => {
    const rows = say('show ports R-1');
    expect(rows.slice(1, 5)).toEqual([
      '1      up         lan      -          -        192.168.1.1      SW-1 (port 24)',
      '  1.10 up         sub      10         -        192.168.10.1     via port 1',
      '  1.20 up         sub      20         -        192.168.20.1     via port 1',
      '  1.30 up         sub      30         -        192.168.30.1     via port 1',
    ]);
  });

  it('show ip', () => {
    expect(say('show ip of R-1').slice(4)).toEqual([
      '  port 1: 192.168.1.1 / 255.255.255.0',
      '  port 1.10: 192.168.10.1 / 255.255.255.0',
      '  port 1.20: 192.168.20.1 / 255.255.255.0',
      '  port 1.30: 192.168.30.1 / 255.255.255.0',
      '  port 2: 203.0.113.2 / 255.255.255.252',
    ]);
  });

  it('show routes: the way out is the sub-interface', () => {
    expect(say('show routes of R-1')).toEqual([
      'ROUTES of R-1',
      'DESTINATION          VIA              OUT       KIND',
      '203.0.113.0/30       -                port 2    connected',
      '192.168.1.0/24       -                port 1    connected',
      '192.168.10.0/24      -                port 1.10 connected',
      '192.168.20.0/24      -                port 1.20 connected',
      '192.168.30.0/24      -                port 1.30 connected',
      'default              203.0.113.1      port 2    default (gateway)',
    ]);
  });

  it('show routes keeps its columns when no sub-interface is there', () => {
    expect(say('show routes of R-1')[1]).toContain('OUT       KIND');
    network().updateDevice(device('R-1').id, {
      ports: device('R-1').ports!.map((p) => ({ ...p, subinterfaces: undefined })),
    });
    expect(say('show routes of R-1')[1]).toBe('DESTINATION          VIA              OUT      KIND');
  });

  it('show vlans: the VLANs of the sub-interfaces, next to the ports of the switch', () => {
    expect(say('show vlans')).toEqual([
      'VLAN   MEMBERS',
      '1      SW-1 (ports 3,4,6,7,8,10,11,12,13,14,15,16,17,18,19,20,21,22,23)',
      '10     R-1 (port 1.10), SW-1 (ports 1,2)',
      '20     R-1 (port 1.20), SW-1 (port 5)',
      '30     R-1 (port 1.30), SW-1 (port 9)',
      '  SW-1 port 24 is a trunk for every VLAN',
    ]);
  });

  it('show dhcp: the pool of a sub-interface is said by its name', () => {
    const rows = say('show dhcp');
    expect(rows).toContain('  192.168.10.100   PC-1 eth0                from R-1 port 1.10');
    expect(rows[2]).toMatch(/^ {2}R-1 port 1\.10 +192\.168\.10\.100 – 192\.168\.10\.199 +gateway 192\.168\.10\.1/);
  });

  it('show nat and show config name a sub-interface that does NAT', () => {
    say('interface 1.20 nat on R-1');
    expect(say('show nat of R-1').slice(0, 3)).toEqual([
      'NAT of R-1',
      '  interface 1.20 what leaves by it takes the address 192.168.20.1',
      '  interface 2   what leaves by it takes the address 203.0.113.2',
    ]);
    expect(say('show config of R-1').find((row) => row.startsWith('  nat:'))).toContain('on interface 1.20, 2');
  });
});

describe('interface <port>.<vlan> …', () => {
  it('makes the sub-interface with its first setting, and keeps it with the drawing', () => {
    expect(say('interface 1.40 ip 192.168.40.1/24 on R-1')).toEqual([
      'port 1.40 on R-1: 192.168.40.1 / 255.255.255.0',
      '  port 1.40 on R-1 is new: VLAN 40 on port 1, its frames leave the port tagged',
    ]);
    expect(subs('R-1')!.map((s) => s.vlan)).toEqual([10, 20, 30, 40]);
    expect(subs('R-1')!.find((s) => s.vlan === 40)).toEqual({ vlan: 40, ip: '192.168.40.1', subnet: '255.255.255.0' });
    expect(say('interface 1.40 ip 192.168.40.2/24 on R-1')).toEqual([
      'port 1.40 on R-1: 192.168.40.2 / 255.255.255.0',
    ]);
  });

  it('goes up and down, and says when its port is the one that is down', () => {
    expect(say('interface 1.10 down on R-1')).toEqual(['port 1.10 on R-1 is now down']);
    expect(say('interface 1.10 down on R-1')).toEqual(['port 1.10 on R-1 is already down']);
    expect(say('interface 1.10 up on R-1')).toEqual(['port 1.10 on R-1 is now up']);
    say('interface 1 down on R-1');
    expect(say('interface 1.10 up on R-1')).toEqual(['port 1.10 on R-1 is already up, but port 1 is down']);
  });

  it('keeps its state as the window keeps it: down is written, up is not', () => {
    const sub = (vlan: number) => subs('R-1')!.find((s) => s.vlan === vlan);
    say('interface 1.10 down on R-1');
    expect(sub(10)!.enabled).toBe(false);
    say('interface 1.10 up on R-1');
    expect(sub(10)).not.toHaveProperty('enabled');
    // made by its first setting, or by add interface
    say('interface 1.40 up on R-1');
    expect(sub(40)).toEqual({ vlan: 40 });
    say('interface 1.50 down on R-1');
    expect(sub(50)).toEqual({ vlan: 50, enabled: false });
    say('add interface 1.60 on R-1');
    expect(sub(60)).toEqual({ vlan: 60 });
  });

  it('takes a NAT, and a DHCP pool, from its own network', () => {
    expect(say('interface 1.20 nat on R-1')).toEqual([
      'port 1.20 on R-1 now does NAT: what leaves by it takes the address 192.168.20.1',
    ]);
    expect(subs('R-1')!.find((s) => s.vlan === 20)!.nat).toBe(true);
    expect(say('interface 1.20 nat off on R-1')).toEqual([
      'port 1.20 on R-1 no longer does NAT: what leaves by it keeps its own address',
    ]);
    expect(say('interface 1.20 pool 192.168.20.100 to 192.168.20.150 on R-1')[0]).toBe(
      'port 1.20 on R-1 now hands out 192.168.20.100 to 192.168.20.150: 51 addresses, gateway 192.168.20.1'
    );
    expect(say('interface 1.20 pool 192.168.30.100 to 192.168.30.150 on R-1')[0]).toBe(
      '192.168.30.100 is outside 192.168.20.0/24, the network of port 1.20 on R-1'
    );
    expect(say('interface 1.20 pool none on R-1')[0]).toBe('port 1.20 on R-1 no longer hands out addresses');
    expect(subs('R-1')!.find((s) => s.vlan === 20)!.dhcpServer).toBeUndefined();
  });

  it('keeps a pool for a client of the VLAN: its address comes from the sub-interface', () => {
    say('interface 1.20 pool 192.168.20.100 to 192.168.20.150 on R-1');
    say('interface eth0 dhcp on PC-3');
    expect(say('show ip of PC-3').join('\n')).toContain('192.168.20.100');
  });

  it('puts a sub-interface in a zone on a firewall only', () => {
    expect(say('interface 1.10 zone dmz on R-1')).toEqual([
      'security zones are set on the ports of a firewall: R-1 is a Router',
    ]);
    network().updateDevice(device('R-1').id, { type: 'Firewall' });
    expect(say('interface 1.10 zone dmz on R-1')).toEqual(['port 1.10 on R-1 is now in zone dmz']);
    expect(say('interface 1.10 zone none on R-1')).toEqual(['port 1.10 on R-1 is in no security zone now']);
  });

  it('refuses a network another interface of the router is on, in English whatever the language', () => {
    setLanguage('it');
    expect(say('interface 1.30 ip 192.168.20.77/24 on R-1')).toEqual([
      '192.168.20.0/24 overlaps port 1.20 (192.168.20.0/24): two interfaces of one device cannot share a network',
    ]);
    expect(say('interface 1.30 ip 192.168.1.9/24 on R-1')[0]).toContain('overlaps port 1 (192.168.1.0/24)');
    expect(subs('R-1')!.find((s) => s.vlan === 30)!.ip).toBe('192.168.30.1');
    expect(say('interface 1.30 ip 300.1.1.1 on R-1')).toEqual(['"300.1.1.1" is not a valid IPv4 address']);
  });

  it('writes nothing when the first setting is refused', () => {
    expect(say('interface 1.40 pool 192.168.40.5 to 192.168.40.9 on R-1')[0]).toContain('has no address');
    expect(subs('R-1')!.map((s) => s.vlan)).toEqual([10, 20, 30]);
    expect(say('interface 1.40 ip none on R-1')).toEqual([
      'R-1 has no interface 1.40',
      '  make it first: interface 1.40 ip <address>/<prefix> on R-1',
    ]);
  });

  it('clears an address', () => {
    expect(say('interface 1.30 ip none on R-1')).toEqual(['port 1.30 on R-1 has no address now']);
    expect(subs('R-1')!.find((s) => s.vlan === 30)!.ip).toBeUndefined();
  });

  it('keeps the address its DHCP pool is in, and says how to go on', () => {
    const hint = '  change the pool first, or take it away: interface 1.10 pool none on R-1';
    expect(say('interface 1.10 ip 192.168.50.1/24 on R-1')).toEqual([
      '192.168.10.100 is outside 192.168.50.0/24, the network of port 1.10 on R-1',
      hint,
    ]);
    // a narrower network the pool no longer fits
    expect(say('interface 1.10 ip 192.168.10.1/25 on R-1')).toEqual([
      '192.168.10.199 is outside 192.168.10.0/25, the network of port 1.10 on R-1',
      hint,
    ]);
    expect(say('interface 1.10 ip none on R-1')).toEqual([
      'port 1.10 on R-1 has no address: a pool hands out the network of its interface',
      hint,
    ]);
    expect(subs('R-1')!.find((s) => s.vlan === 10)).toMatchObject({ ip: '192.168.10.1', subnet: '255.255.255.0' });
    expect(firstPoolProblem(device('R-1'))).toBeUndefined();
    // an address the pool still fits is taken; with no pool, any
    expect(say('interface 1.10 ip 192.168.10.2/24 on R-1')).toEqual(['port 1.10 on R-1: 192.168.10.2 / 255.255.255.0']);
    say('interface 1.10 pool none on R-1');
    expect(say('interface 1.10 ip 192.168.50.1/24 on R-1')).toEqual(['port 1.10 on R-1: 192.168.50.1 / 255.255.255.0']);
  });

  it('refuses what a sub-interface has not', () => {
    expect(say('interface 1.10 gateway 1.2.3.4 on R-1')[0]).toBe('port 1.10 on R-1 is a sub-interface: it has no gateway of its own');
    expect(say('interface 1.10 dns 1.2.3.4 on R-1')[0]).toContain('a DNS server is named on a network card');
    expect(say('interface 1.10 trunk all on R-1')[0]).toContain('one VLAN of its port');
    expect(say('interface 1.10 dhcp on R-1')[0]).toContain('DHCP gives an address to the network cards of end devices');
    expect(say('interface 1.10 native 5 on R-1')[0]).toContain('trunk port of a switch');
  });

  it('refuses a switch and a host, and says what a switch does', () => {
    expect(say('interface 1.10 ip 10.1.1.1/24 on SW-1')).toEqual([
      'SW-1 is a Switch: sub-interfaces belong to the ports of a router or a firewall',
      '  a switch carries VLANs on a trunk: interface <n> trunk <vlans> on SW-1',
    ]);
    expect(say('interface 1.10 ip 10.1.1.1/24 on PC-1')).toEqual([
      'PC-1 is a PC: sub-interfaces belong to the ports of a router or a firewall',
    ]);
  });

  it('wants the port to be there, and the VLAN to be one', () => {
    expect(say('interface 9.10 ip 10.1.1.1/24 on R-1')).toEqual([
      'R-1 has no port 9 (it has: ports 1-4): a sub-interface is a VLAN on a port',
    ]);
    expect(say('interface 1.5000 up on R-1')).toEqual(['VLAN id must be a number from 1 to 4094, got "5000"']);
  });

  it('works inside use <device>', () => {
    say('use R-1');
    expect(say('interface 1.10 down', 'R-1')).toEqual(['port 1.10 on R-1 is now down']);
  });
});

describe('the address of a port, next to the sub-interfaces of the router', () => {
  const overlap = (network: string, peer: string) =>
    `${network} overlaps ${peer}: two interfaces of one device cannot share a network`;

  it('refuses a port on the network of a sub-interface, in English whatever the language', () => {
    setLanguage('it');
    expect(say('interface 2 ip 192.168.10.9/24 on R-1')).toEqual([
      overlap('192.168.10.0/24', 'port 1.10 (192.168.10.0/24)'),
    ]);
    // its own sub-interfaces too
    expect(say('interface 1 ip 192.168.20.9/24 on R-1')).toEqual([
      overlap('192.168.20.0/24', 'port 1.20 (192.168.20.0/24)'),
    ]);
    // a wider network that holds one
    expect(say('interface 3 ip 192.168.0.1/16 on R-1')).toEqual([
      overlap('192.168.0.0/16', 'port 1.10 (192.168.10.0/24)'),
    ]);
    const ports = device('R-1').ports!;
    expect(ports.map((p) => p.ip)).toEqual(['192.168.1.1', '203.0.113.2', undefined, undefined]);
    expect(firstInterfaceProblem('Router', ports, [])).toBeUndefined();
  });

  it('accepts a port on the network of another port, as the window does', () => {
    expect(say('interface 3 ip 192.168.1.5/24 on R-1')).toEqual(['port 3 on R-1: 192.168.1.5 / 255.255.255.0']);
    expect(firstInterfaceProblem('Router', device('R-1').ports!, [])).toBeUndefined();
  });
});

describe('add interface, remove interface', () => {
  it('makes one with no address', () => {
    expect(say('add interface 1.40 on R-1')).toEqual([
      'port 1.40 on R-1 created: VLAN 40 on port 1',
      '  it has no address yet: interface 1.40 ip <address>/<prefix> on R-1',
    ]);
    expect(say('add interface 1.40 on R-1')).toEqual(['port 1.40 on R-1 exists already']);
  });

  it('takes one away, and the port keeps the rest', () => {
    expect(say('remove interface 1.20 from R-1')).toEqual(['port 1.20 on R-1 removed']);
    expect(subs('R-1')!.map((s) => s.vlan)).toEqual([10, 30]);
    expect(say('remove interface 1.20 from R-1')).toEqual(['R-1 has no interface 1.20']);
    say('remove interface 1.10 from R-1');
    say('remove interface 1.30 from R-1');
    expect(subs('R-1')).toBeUndefined();
  });

  it('names the forwards that published it', () => {
    say('add forward web from interface 1.30 to Server-1 on R-1');
    expect(say('remove interface 1.30 from R-1')).toEqual([
      'port 1.30 on R-1 removed',
      '  warning: forward 1 publishes it: remove forward 1 from R-1',
    ]);
  });

  it('is refused on a switch and on a port that is not there', () => {
    expect(say('add interface 1.40 on SW-1')[0]).toContain('sub-interfaces belong to the ports of a router or a firewall');
    expect(say('remove interface 9.10 from R-1')[0]).toContain('R-1 has no port 9');
  });
});

describe('add forward from a sub-interface', () => {
  it('publishes the address of the sub-interface', () => {
    expect(say('add forward web from interface 1.30 to Server-1 on R-1')).toEqual([
      'R-1: forward 1 added — forward web from interface 1.30 to 192.168.30.10',
      '  Server-1 → 192.168.30.10',
      '  from outside it is reached at 192.168.30.1',
    ]);
    expect(device('R-1').portForwards).toEqual([
      expect.objectContaining({ service: 'web', port: 1, vlan: 30, to: '192.168.30.10' }),
    ]);
    expect(say('add forward web from interface 1.30 to Server-1 on R-1')).toEqual(['R-1 already has it: forward 1']);
    expect(say('show nat of R-1').join('\n')).toContain('from interface 1.30 (192.168.30.1) to 192.168.30.10');
  });

  it('wants the sub-interface to exist', () => {
    expect(say('add forward web from interface 1.50 to Server-1 on R-1')).toEqual([
      'R-1 has no interface 1.50',
      '  make it first: add interface 1.50 on R-1',
    ]);
  });

  it('suggests no sub-interface that could not be made', () => {
    expect(say('add forward web from interface 9.30 to Server-1 on R-1')).toEqual([
      'R-1 has no port 9 (it has: ports 1-4): a sub-interface is a VLAN on a port',
    ]);
    expect(say('add forward web from interface 1.0 to Server-1 on R-1')).toEqual([
      'VLAN id must be a number from 1 to 4094, got "0"',
    ]);
    expect(say('add forward web from interface 1.4095 to Server-1 on R-1')).toEqual([
      'VLAN id must be a number from 1 to 4094, got "4095"',
    ]);
    expect(device('R-1').portForwards ?? []).toEqual([]);
  });

  it('keeps a plain port forward as it was', () => {
    expect(say('add forward web from interface 2 to Server-1 on R-1')[0]).toBe(
      'R-1: forward 1 added — forward web from interface 2 to 192.168.30.10'
    );
    expect(device('R-1').portForwards![0].vlan).toBeUndefined();
  });
});

describe('interface <n> native <vlan> on a trunk', () => {
  it('sets the native VLAN, and takes it back to 1', () => {
    // R-1 at the other end has no sub-interface for VLAN 99: nothing to warn of
    expect(say('interface 24 native 99 on SW-1')).toEqual(['port 24 on SW-1: native VLAN is now 99']);
    expect(device('SW-1').ports!.find((p) => p.id === 24)!.nativeVlan).toBe(99);
    expect(say('show vlans').at(-1)).toBe('  SW-1 port 24 is a trunk for every VLAN, native VLAN 99');
    expect(say('interface 24 native 99 on SW-1')).toEqual(['port 24 on SW-1: the native VLAN is 99 already']);
    expect(say('interface 24 native none on SW-1')[0]).toBe('port 24 on SW-1: native VLAN is now 1 (the default)');
    expect(device('SW-1').ports!.find((p) => p.id === 24)!.nativeVlan).toBeUndefined();
  });

  it('warns when the trunk does not carry that VLAN', () => {
    say('interface 24 trunk 10,20 on SW-1');
    expect(say('interface 24 native 30 on SW-1')[1]).toBe(
      '  warning: VLAN 30 is not in the list of the trunk: untagged frames of it are not carried'
    );
    expect(say('show vlans').join('\n')).toContain('SW-1 port 24 is a trunk with native VLAN 30');
  });

  it('is refused on an access port, with the reason, and on what is not a switch', () => {
    expect(say('interface 5 native 20 on SW-1')).toEqual([
      'port 5 on SW-1 is an access port: a native VLAN is the VLAN a trunk carries untagged',
      '  make it a trunk first: interface 5 trunk <vlans>|all on SW-1',
    ]);
    expect(say('interface 1 native 20 on R-1')[0]).toBe('a native VLAN is set on a trunk port of a switch: R-1 is a Router');
  });

  it('warns when the switch at the other end puts untagged frames in another VLAN, not when the two agree', () => {
    network().addDevice({
      type: 'Switch',
      templateId: 'tpl-switch',
      label: 'SW-2',
      ip: '',
      subnet: '',
      gateway: '',
      position: { x: 0, y: 0 },
      ports: [
        { id: 1, enabled: true, portType: 'trunk' },
        { id: 2, enabled: true, portType: 'access', vlan: 10 },
      ],
    });
    expect(say('connect SW-1 to SW-2')).toEqual(['connected SW-1 (port 3) ↔ SW-2 (port 1)']);
    say('interface 3 trunk all on SW-1');

    expect(say('interface 3 native 99 on SW-1')).toEqual([
      'port 3 on SW-1: native VLAN is now 99',
      '  warning: port 1 on SW-2, at the other end, puts untagged frames in VLAN 1: they change VLAN on this cable',
    ]);
    expect(say('interface 1 native 99 on SW-2')).toEqual(['port 1 on SW-2: native VLAN is now 99']);
    expect(say('interface 1 native none on SW-2')).toEqual([
      'port 1 on SW-2: native VLAN is now 1 (the default)',
      '  warning: port 3 on SW-1, at the other end, puts untagged frames in VLAN 99: they change VLAN on this cable',
    ]);
  });

  it('reads any device that bridges at the other end as the engine does, not only a switch', () => {
    network().addDevice({
      type: 'Bridge',
      templateId: 'tpl-bridge',
      label: 'BR-1',
      ip: '',
      subnet: '',
      gateway: '',
      position: { x: 0, y: 0 },
      ports: [
        { id: 1, enabled: true, portType: 'trunk' },
        { id: 2, enabled: true, portType: 'access', vlan: 10 },
      ],
    });
    expect(say('connect SW-1 to BR-1')).toEqual(['connected SW-1 (port 3) ↔ BR-1 (port 1)']);
    say('interface 3 trunk all on SW-1');
    expect(say('interface 3 native 99 on SW-1')).toEqual([
      'port 3 on SW-1: native VLAN is now 99',
      '  warning: port 1 on BR-1, at the other end, puts untagged frames in VLAN 1: they change VLAN on this cable',
    ]);
  });

  it('warns when the router at the other end has a sub-interface for that VLAN', () => {
    expect(say('interface 24 native 10 on SW-1')).toEqual([
      'port 24 on SW-1: native VLAN is now 10',
      '  warning: VLAN 10 now reaches R-1 untagged, on the address of port 1: sub-interface 1.10 no longer gets it',
    ]);
  });

  it('is lost with the trunk: an access port keeps no native VLAN', () => {
    say('interface 24 native 99 on SW-1');
    say('interface 24 access 10 on SW-1');
    expect(device('SW-1').ports!.find((p) => p.id === 24)!.nativeVlan).toBeUndefined();
  });
});
