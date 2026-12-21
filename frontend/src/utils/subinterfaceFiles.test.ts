/**
 * Sub-interfaces under a router port, the native VLAN of a switch trunk and
 * the VLAN of a port forward, through the two file formats: the project file
 * (.pixelcake.json, which is written as version 2 only when a drawing uses
 * them) and the YAML export/import.
 */

import { describe, it, expect } from 'vitest';
import type { NetworkDevice, PortForward, ProjectFile, SubInterface } from '@/types';
import { PROJECT_FILE_FORMAT } from '@/types';
import { device, host, link, nic, port, switchWith } from '@/test/networkFixtures';
import {
  DEFAULT_NETWORK_SETTINGS,
  parseProjectFile,
  projectFileVersion,
  serializeProject,
} from './projectFile';
import { normalizeBindings } from '@/engine';
import { generateYaml } from './exportYaml';
import { firstInterfaceProblem, subinterfaceProblems } from './interfaceProblems';
import fixtureText from '../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';
import { parseYamlTopology } from './importYaml';

const MASK = '255.255.255.0';

const SUBS: SubInterface[] = [
  {
    vlan: 10,
    ip: '192.168.10.1',
    subnet: MASK,
    dhcpServer: { start: '192.168.10.100', end: '192.168.10.199', gateway: '192.168.10.1' },
    description: 'staff',
  },
  { vlan: 20, enabled: false, ip: '192.168.20.1', subnet: MASK, nat: true },
  { vlan: 30, ip: '192.168.30.1', subnet: MASK, securityZone: 'dmz' },
];

const FORWARD: PortForward = { id: 'forward-1', service: 'web', port: 1, vlan: 30, to: '192.168.30.10' };

function router(overrides: Partial<NetworkDevice> = {}): NetworkDevice {
  return device({
    id: 'r1',
    label: 'R-1',
    type: 'Router',
    ip: '192.168.1.1',
    ports: [
      port(1, { ip: '192.168.1.1', subnet: MASK, portType: 'lan', subinterfaces: SUBS }),
      port(2, { ip: '203.0.113.2', subnet: '255.255.255.252', nat: true }),
    ],
    ...overrides,
  });
}

function trunkSwitch(nativeVlan?: number): NetworkDevice {
  return switchWith('sw', [port(1, { vlan: 10 }), port(24, { portType: 'trunk', vlan: [], nativeVlan })], {
    label: 'SW-1',
    mac: '02:00:00:00:00:A1',
  });
}

function projectOf(devices: NetworkDevice[]): ProjectFile {
  return {
    format: PROJECT_FILE_FORMAT,
    version: 1,
    name: 'Stick',
    description: '',
    savedAt: '2026-12-21T10:00:00.000Z',
    settings: { ...DEFAULT_NETWORK_SETTINGS },
    activeCanvasId: 'canvas-1',
    canvases: [
      {
        id: 'canvas-1',
        name: 'Canvas 1',
        devices,
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        deviceCounter: 1,
        connectionCounter: 1,
      },
    ],
    templates: { devices: [], connections: [] },
  };
}

const versionOf = (devices: NetworkDevice[]) =>
  JSON.parse(serializeProject(projectOf(devices))).version as number;

describe('the version of a project file', () => {
  it('is 1 for a drawing that uses none of the new fields', () => {
    expect(versionOf([host('pc', '10.0.0.2'), switchWith('sw', [port(1)])])).toBe(1);
    expect(versionOf([router({ ports: [port(1, { ip: '10.0.0.1', subnet: MASK })] })])).toBe(1);
  });

  it('is 1 for a port with an empty list of sub-interfaces, and for the native VLAN 1', () => {
    expect(versionOf([router({ ports: [port(1, { subinterfaces: [] })] })])).toBe(1);
    expect(versionOf([trunkSwitch(1)])).toBe(1);
    expect(versionOf([trunkSwitch()])).toBe(1);
  });

  it('is 2 for a port with sub-interfaces', () => {
    expect(versionOf([router()])).toBe(2);
  });

  it('is 2 for a native VLAN other than 1', () => {
    expect(versionOf([trunkSwitch(99)])).toBe(2);
  });

  it('is 1 for a native VLAN where nothing reads it: an access port, a router port', () => {
    // (a YAML file can put one there: the window and the terminal never do)
    const mac = '02:00:00:00:00:A1';
    expect(versionOf([switchWith('sw', [port(3, { portType: 'access', vlan: 10, nativeVlan: 20 })], { mac })])).toBe(1);
    expect(versionOf([router({ ports: [port(1, { ip: '192.168.1.1', subnet: MASK, nativeVlan: 30 })] })])).toBe(1);
    // a trunk named by its list of VLANs is one, and its native VLAN is read
    expect(versionOf([switchWith('sw', [port(24, { vlan: [10, 20], nativeVlan: 20 })], { mac })])).toBe(2);
  });

  it('is 1 for what the engine reads on no device of that kind: a trunk on a router, sub-interfaces on a switch', () => {
    const mac = '02:00:00:00:00:A1';
    expect(versionOf([router({ ports: [port(1, { portType: 'trunk', nativeVlan: 30 })] })])).toBe(1);
    expect(versionOf([switchWith('sw', [port(24, { portType: 'trunk', subinterfaces: SUBS })], { mac })])).toBe(1);
    // a switch of a type of its own is a switch, a firewall routes
    expect(versionOf([switchWith('sw', [port(24, { portType: 'trunk', nativeVlan: 30 })], { mac, type: 'Core Switch' })])).toBe(2);
    expect(versionOf([router({ type: 'Edge Firewall' })])).toBe(2);
    // the engine reads the native VLAN on every device that bridges, not only on a switch
    expect(versionOf([switchWith('br', [port(1, { portType: 'trunk', nativeVlan: 30 })], { mac, type: 'Bridge' })])).toBe(2);
  });

  it('is 2 for a port forward that names a VLAN, and 1 for one that does not', () => {
    expect(versionOf([router({ ports: [port(1)], portForwards: [FORWARD] })])).toBe(2);
    const plain: PortForward = { id: 'forward-1', service: 'web', port: 1, to: '10.0.0.5' };
    expect(versionOf([router({ ports: [port(1)], portForwards: [plain] })])).toBe(1);
  });

  it('a file of version 1 and one of version 2 are both read, a newer one is refused', () => {
    for (const version of [1, 2]) {
      const file = JSON.parse(serializeProject(projectOf([host('pc', '10.0.0.2')])));
      file.version = version;
      expect(parseProjectFile(JSON.stringify(file)).ok).toBe(true);
    }
    const newer = JSON.parse(serializeProject(projectOf([host('pc', '10.0.0.2')])));
    newer.version = 3;
    expect(parseProjectFile(JSON.stringify(newer)).ok).toBe(false);
  });

  it('is what a read project says it needs', () => {
    const plain = parseProjectFile(serializeProject(projectOf([host('pc', '10.0.0.2')])));
    const stick = parseProjectFile(serializeProject(projectOf([router()])));
    expect(plain.ok && plain.project.version).toBe(1);
    expect(stick.ok && stick.project.version).toBe(2);
    expect(plain.ok && projectFileVersion(plain.project)).toBe(1);
  });
});

describe('sub-interfaces, native VLAN and forward VLAN in a project file', () => {
  const drawing = () => [
    router({ portForwards: [FORWARD] }),
    trunkSwitch(99),
  ];

  it('come back exactly as they were saved', () => {
    const original = drawing();
    const result = parseProjectFile(serializeProject(projectOf(original)));
    expect(result).toMatchObject({ ok: true, warnings: [] });
    if (!result.ok) return;
    expect(result.project.canvases[0].devices).toEqual(original);
  });

  it('are written in a fixed order, after the address fields of the port', () => {
    const saved = JSON.parse(serializeProject(projectOf(drawing()))).canvases[0].devices;
    const first = saved[0].ports[0];
    expect(Object.keys(first)).toEqual(['id', 'enabled', 'portType', 'ip', 'subnet', 'subinterfaces']);
    expect(Object.keys(first.subinterfaces[0])).toEqual(['vlan', 'ip', 'subnet', 'dhcpServer', 'description']);
    expect(Object.keys(first.subinterfaces[0].dhcpServer)).toEqual(['start', 'end', 'gateway']);
    expect(Object.keys(first.subinterfaces[1])).toEqual(['vlan', 'enabled', 'ip', 'subnet', 'nat']);
    expect(Object.keys(first.subinterfaces[2])).toEqual(['vlan', 'ip', 'subnet', 'securityZone']);
    expect(Object.keys(saved[0].portForwards[0])).toEqual(['id', 'service', 'port', 'vlan', 'to']);
    expect(Object.keys(saved[1].ports[1])).toEqual(['id', 'enabled', 'vlan', 'portType', 'nativeVlan']);
  });

  it('two saves of the same drawing are the same text', () => {
    expect(serializeProject(projectOf(drawing()))).toBe(serializeProject(projectOf(drawing())));
  });

  it('drops what cannot be read, keeps the first sub-interface of each VLAN, and says so', () => {
    const damaged = JSON.parse(serializeProject(projectOf(drawing())));
    const [r, sw] = damaged.canvases[0].devices;
    r.ports[0].subinterfaces = [
      SUBS[0],
      { vlan: 10, ip: '192.168.99.1', subnet: MASK },
      { vlan: 0, ip: '1.1.1.1' },
      { vlan: 4095 },
      { vlan: 1.5 },
      { vlan: '20' },
      'sub',
      { ip: '1.1.1.2' },
      { ...SUBS[2], dhcpServer: { start: '192.168.30.2' } },
    ];
    sw.ports[1].nativeVlan = 5000;

    const result = parseProjectFile(JSON.stringify(damaged));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [rr, ss] = result.project.canvases[0].devices;
    expect(rr.ports?.[0].subinterfaces).toEqual([SUBS[0], { vlan: 30, ip: '192.168.30.1', subnet: MASK, securityZone: 'dmz' }]);
    expect(ss.ports?.[1].nativeVlan).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
  });

  it('a list of sub-interfaces that is no list is left out', () => {
    const damaged = JSON.parse(serializeProject(projectOf(drawing())));
    damaged.canvases[0].devices[0].ports[0].subinterfaces = 'many';
    const result = parseProjectFile(JSON.stringify(damaged));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.canvases[0].devices[0].ports?.[0].subinterfaces).toBeUndefined();
    expect(result.project.canvases[0].devices[0].ports?.[0].ip).toBe('192.168.1.1');
  });

  it('a forward whose VLAN is not a VLAN is dropped, one without a VLAN is kept', () => {
    const damaged = JSON.parse(serializeProject(projectOf(drawing())));
    const plain = { id: 'forward-2', service: 'web', port: 2, to: '10.0.0.5' };
    damaged.canvases[0].devices[0].portForwards = [
      { ...FORWARD, vlan: 0 },
      { ...FORWARD, vlan: '30' },
      { ...FORWARD, vlan: 10.5 },
      plain,
      FORWARD,
    ];
    const result = parseProjectFile(JSON.stringify(damaged));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.canvases[0].devices[0].portForwards).toEqual([plain, FORWARD]);
  });

  it('a file written before them opens with no warning', () => {
    const result = parseProjectFile(serializeProject(projectOf([router({ ports: [port(1, { ip: '10.0.0.1', subnet: MASK })] })])));
    expect(result).toMatchObject({ ok: true, warnings: [] });
  });
});

describe('sub-interfaces through YAML', () => {
  function roundTrip(devices: NetworkDevice[]) {
    const yaml = generateYaml(devices, []);
    const result = parseYamlTopology(yaml);
    return { yaml, ...result };
  }
  const portsOf = (devices: NetworkDevice[], label: string) => devices.find(d => d.label === label)?.ports;

  it('come back as they were written, with the native VLAN and the forward VLAN', () => {
    const { devices, warnings } = roundTrip([router({ portForwards: [FORWARD] }), trunkSwitch(99)]);
    expect(warnings).toEqual([]);
    expect(portsOf(devices, 'R-1')?.[0].subinterfaces).toEqual(SUBS);
    expect(portsOf(devices, 'SW-1')?.[1].nativeVlan).toBe(99);
    expect(devices.find(d => d.label === 'R-1')?.portForwards).toEqual([{ ...FORWARD, id: 'forward-1' }]);
  });

  it('a description on two lines, of a sub-interface or of a port, comes back as it was', () => {
    const subs: SubInterface[] = [{ vlan: 10, ip: '192.168.10.1', subnet: MASK, description: 'staff\nfloor 2' }];
    const ports = [port(1, { ip: '192.168.1.1', subnet: MASK, description: 'to SW-1\r\nrack A', subinterfaces: subs })];
    const { yaml, devices, warnings } = roundTrip([router({ ports })]);
    expect(warnings).toEqual([]);
    expect(yaml).toContain('description: "staff\\nfloor 2"');
    const [back] = portsOf(devices, 'R-1') ?? [];
    expect(back?.description).toBe('to SW-1\nrack A');
    expect(back?.subinterfaces?.[0].description).toBe('staff\nfloor 2');
  });

  it('a port without them is written and read as before', () => {
    const { yaml, devices } = roundTrip([router({ ports: [port(1, { ip: '10.0.0.1', subnet: MASK })] })]);
    expect(yaml).not.toContain('subinterfaces');
    expect(yaml).not.toContain('native_vlan');
    expect(portsOf(devices, 'R-1')?.[0].subinterfaces).toBeUndefined();
  });

  it('writes them the way a person would read them, and the forward never as interface 1.30', () => {
    const { yaml } = roundTrip([router({ portForwards: [FORWARD] })]);
    expect(yaml).toContain(
      [
        '          subinterfaces:',
        '            - vlan: 10',
        '              ip: 192.168.10.1',
        '              subnet: 255.255.255.0',
        '              dhcp_server:',
        '                start: 192.168.10.100',
        '                end: 192.168.10.199',
        '                gateway: 192.168.10.1',
        '              description: staff',
        '            - vlan: 20',
        '              enabled: false',
      ].join('\n')
    );
    expect(yaml).toContain(['          interface: 1', '          vlan: 30', '          to: 192.168.30.10'].join('\n'));
    expect(yaml).not.toMatch(/interface: 1\.\d/);
  });

  it('writes the native VLAN under its port', () => {
    const { yaml } = roundTrip([trunkSwitch(99)]);
    expect(yaml).toContain('native_vlan: 99');
  });

  it('leaves out, with a warning each, a VLAN out of range, a repeated one, a bad address and a bad pool', () => {
    const text = [
      'pixelcake:',
      '  devices:',
      '    - name: R-1',
      '      type: Router',
      '      ports:',
      '        - id: 1',
      '          native_vlan: 5000',
      '          subinterfaces:',
      '            - vlan: 10',
      '              ip: 192.168.10.1',
      '            - vlan: 10',
      '              ip: 192.168.11.1',
      '            - vlan: 5000',
      '            - vlan: 20',
      '              ip: not-an-address',
      '            - vlan: 30',
      '              dhcp_server:',
      '                start: 192.168.30.100',
      '            - ip: 1.2.3.4',
      '  connections: []',
    ].join('\n');
    const result = parseYamlTopology(text);
    const subs = result.devices[0].ports?.[0].subinterfaces;
    expect(subs?.map(s => s.vlan)).toEqual([10, 20, 30]);
    expect(subs?.[0].ip).toBe('192.168.10.1');
    expect(subs?.[1].ip).toBe('not-an-address');
    expect(subs?.[2].dhcpServer).toBeUndefined();
    expect(result.devices[0].ports?.[0].nativeVlan).toBeUndefined();
    expect(result.warnings).toHaveLength(6);
  });

  it('keeps sub-interfaces on a device that is not a router, and says they are ignored', () => {
    const text = [
      'pixelcake:',
      '  devices:',
      '    - name: SW-1',
      '      type: Switch',
      '      ports:',
      '        - id: 1',
      '          subinterfaces:',
      '            - vlan: 10',
      '  connections: []',
    ].join('\n');
    const result = parseYamlTopology(text);
    expect(result.devices[0].ports?.[0].subinterfaces).toEqual([{ vlan: 10 }]);
    expect(result.warnings).toEqual([
      'SW-1: le sottointerfacce funzionano solo su un router o un firewall; restano nel disegno ma sono ignorate',
    ]);
  });

  it('a custom router type counts as a router', () => {
    const edge = router({ type: 'Edge Router' });
    expect(roundTrip([edge]).warnings).toEqual([]);
  });

  it('a forward whose VLAN is out of range is left out whole, as the project file does', () => {
    const text = [
      'pixelcake:',
      '  devices:',
      '    - name: R-1',
      '      type: Router',
      '      port_forwards:',
      '        - service: web',
      '          interface: 1',
      '          vlan: 9000',
      '          to: 10.0.0.5',
      '  connections: []',
    ].join('\n');
    const result = parseYamlTopology(text);
    // (without its VLAN it would publish the address of port 1 itself)
    expect(result.devices[0].portForwards ?? []).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/9000/);
  });

  it('the cards and cables of the drawing are not touched', () => {
    const pc = host('pc', '192.168.10.10', '192.168.10.1', { label: 'PC-1', nics: [nic({ ip: '192.168.10.10', gateway: '192.168.10.1' })] });
    const yaml = generateYaml([router(), trunkSwitch(), pc], [link('r1', 'sw', { sourcePort: 1, targetPort: 24 })]);
    const result = parseYamlTopology(yaml);
    expect(result.warnings).toEqual([]);
    expect(result.connections).toHaveLength(1);
  });
});

describe('the fixture of the router on a stick', () => {
  const result = parseProjectFile(fixtureText);
  const project = result.ok ? result.project : undefined;
  const devices = project?.canvases[0].devices ?? [];
  const connections = project?.canvases[0].connections ?? [];
  const byLabel = (label: string) => devices.find(d => d.label === label)!;

  it('opens with no warning, as version 2, and is what saving it again writes', () => {
    expect(result).toMatchObject({ ok: true, warnings: [] });
    expect(project?.version).toBe(2);
    expect(serializeProject(project!)).toBe(fixtureText.replace(/\r\n/g, '\n'));
  });

  it('has the router of the plan: a trunk port with three sub-interfaces, and the Internet port with NAT', () => {
    const r1 = byLabel('R-1');
    expect(r1.type).toBe('Router');
    expect(r1.gateway).toBe('203.0.113.1');
    const [trunk, wan] = r1.ports!;
    expect(trunk).toMatchObject({ id: 1, name: 'Trunk to SW-1', ip: '192.168.1.1', subnet: MASK });
    expect(trunk.subinterfaces).toEqual([
      {
        vlan: 10,
        ip: '192.168.10.1',
        subnet: MASK,
        dhcpServer: { start: '192.168.10.100', end: '192.168.10.199', gateway: '192.168.10.1' },
      },
      { vlan: 20, ip: '192.168.20.1', subnet: MASK },
      { vlan: 30, ip: '192.168.30.1', subnet: MASK },
    ]);
    expect(wan).toMatchObject({ id: 2, name: 'To the Internet', ip: '203.0.113.2', subnet: '255.255.255.252', nat: true });
  });

  it('has the switch, with its trunk to the router and an access port for each VLAN', () => {
    const sw = byLabel('SW-1');
    expect(sw).toMatchObject({ ip: '192.168.1.2', subnet: MASK, gateway: '192.168.1.1' });
    const vlanOf = (id: number) => sw.ports!.find(p => p.id === id)?.vlan;
    expect([1, 2, 5, 9].map(vlanOf)).toEqual([10, 10, 20, 30]);
    expect(sw.ports!.find(p => p.id === 24)).toMatchObject({ portType: 'trunk' });
    expect(sw.ports!.find(p => p.id === 24)?.vlan).toBeUndefined();
    expect(sw.ports!.find(p => p.id === 24)?.nativeVlan).toBeUndefined();
  });

  it('has the Internet at the other end of the router, and hosts as described', () => {
    expect(byLabel('Internet')).toMatchObject({ type: 'Cloud', ip: '203.0.113.1', subnet: '255.255.255.252' });
    for (const name of ['PC-1', 'PC-2']) expect(byLabel(name).nics?.[0].dhcp).toBe(true);
    expect(byLabel('PC-3').nics?.[0]).toMatchObject({ ip: '192.168.20.10', gateway: '192.168.20.1' });
    expect(byLabel('Server-1')).toMatchObject({ type: 'Server', templateId: 'tpl-webserver' });
    expect(byLabel('Server-1').nics?.[0]).toMatchObject({ ip: '192.168.30.10', gateway: '192.168.30.1' });
  });

  it('has every cable end bound to its port or card', () => {
    expect(connections).toHaveLength(6);
    for (const c of connections) {
      expect(Boolean(c.sourcePort) !== Boolean(c.sourceNic)).toBe(true);
      expect(Boolean(c.targetPort) !== Boolean(c.targetNic)).toBe(true);
    }
    expect(normalizeBindings(devices, connections)).toEqual(connections);
  });

  it('is laid out cleanly: on the grid, no two devices on one place, the trunk above the hosts', () => {
    const places = devices.map(d => d.position);
    for (const { x, y } of places) {
      expect(x % 20).toBe(0);
      expect(y % 20).toBe(0);
    }
    expect(new Set(places.map(p => `${p.x},${p.y}`)).size).toBe(devices.length);
    expect(byLabel('Internet').position.y).toBeLessThan(byLabel('R-1').position.y);
    expect(byLabel('R-1').position.y).toBeLessThan(byLabel('SW-1').position.y);
    expect(byLabel('SW-1').position.y).toBeLessThan(byLabel('PC-1').position.y);
  });

  it('has nothing the checks of the window would refuse', () => {
    const r1 = byLabel('R-1');
    expect(firstInterfaceProblem(r1.type, r1.ports!, r1.nics ?? [])).toBeUndefined();
    const trunk = r1.ports![0];
    trunk.subinterfaces!.forEach((_, index) =>
      expect(subinterfaceProblems(r1.type, r1.ports!, trunk, index)).toEqual({})
    );
    const sw = byLabel('SW-1');
    expect(firstInterfaceProblem(sw.type, sw.ports!, [])).toBeUndefined();
  });

  it('goes through YAML and comes back the same', () => {
    const yaml = generateYaml(devices, connections);
    expect(yaml).not.toMatch(/interface: \d+\.\d/);
    const again = parseYamlTopology(yaml);
    expect(again.warnings).toEqual([]);
    const routerAgain = again.devices.find(d => d.label === 'R-1');
    expect(routerAgain?.ports?.[0].subinterfaces).toEqual(byLabel('R-1').ports![0].subinterfaces);
  });
});
