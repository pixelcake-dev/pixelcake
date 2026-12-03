/**
 * The address of a switch and the spanning tree setting in the files: the
 * project file, YAML and the Terraform sketch keep them, a file written by
 * 0.9.4 (no address, no word about spanning tree being off) opens with no
 * warning and gets the same addresses every time, and what cannot be read is
 * repaired.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { PROJECT_FILE_FORMAT, PROJECT_FILE_VERSION } from '@/types';
import type { NetworkDevice, ProjectFile } from '@/types';
import { setLanguage } from '@/i18n/language';
import { host, nic, port, switchWith } from '@/test/networkFixtures';
import { DEFAULT_NETWORK_SETTINGS, parseProjectFile, serializeProject } from './projectFile';
import { generateYaml } from './exportYaml';
import { parseYamlTopology } from './importYaml';
import { generateTerraform } from './exportTerraform';

beforeEach(() => setLanguage('en'));

function projectOf(devices: unknown[]): string {
  return JSON.stringify({
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    name: 'Lab',
    description: '',
    savedAt: '2026-11-14T10:00:00.000Z',
    settings: { ...DEFAULT_NETWORK_SETTINGS },
    activeCanvasId: 'canvas-1',
    canvases: [
      {
        id: 'canvas-1',
        name: 'Canvas 1',
        devices,
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        deviceCounter: devices.length,
        connectionCounter: 0,
      },
    ],
    templates: { devices: [], connections: [] },
  });
}

function opened(devices: unknown[]) {
  const result = parseProjectFile(projectOf(devices));
  if (!result.ok) throw new Error(result.error);
  return { devices: result.project.canvases[0].devices, warnings: result.warnings };
}

/** What 0.9.4 wrote for a switch: no address, spanning tree left out when it was off */
const oldSwitch = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'Switch',
  templateId: 'tpl-switch',
  label: id,
  ip: '10.0.0.2',
  subnet: '255.255.255.0',
  gateway: '10.0.0.1',
  position: { x: 0, y: 0 },
  portCount: 2,
  ports: [{ id: 1, enabled: true }, { id: 2, enabled: true }],
  ...extra,
});

describe('a project file saved by 0.9.4', () => {
  const file = () => [oldSwitch('dev-0'), oldSwitch('dev-1', { stp: { enabled: true, mode: 'RSTP', priority: 4096 } })];

  it('opens with no warning, and every switch has an address', () => {
    const { devices, warnings } = opened(file());

    expect(warnings).toEqual([]);
    expect(devices.map((d) => d.mac)).toEqual(['02:00:00:00:00:01', '02:00:00:00:00:02']);
  });

  it('gives the same addresses every time the same file is opened', () => {
    expect(opened(file()).devices).toEqual(opened(file()).devices);
  });

  it('leaves an address of a card of the same canvas to the card', () => {
    const pc = { id: 'dev-2', type: 'PC', label: 'PC', ip: '', subnet: '', gateway: '', position: { x: 0, y: 0 },
      nics: [{ id: 'nic-1', name: 'eth0', enabled: true, speed: 'auto', ip: '', subnet: '', gateway: '', mac: '02:00:00:00:00:01' }] };

    expect(opened([oldSwitch('dev-0'), pc]).devices[0].mac).toBe('02:00:00:00:00:02');
  });

  it('does not change a spanning tree that was never set', () => {
    const { devices } = opened(file());

    expect('stp' in devices[0]).toBe(false);
    expect(devices[1].stp).toEqual({ enabled: true, mode: 'RSTP', priority: 4096 });
  });

  it('written again keeps the addresses it was given, and reading that changes nothing', () => {
    const first = parseProjectFile(projectOf(file()));
    if (!first.ok) throw new Error(first.error);
    const text = serializeProject(first.project);
    const second = parseProjectFile(text);
    if (!second.ok) throw new Error(second.error);

    expect(second.warnings).toEqual([]);
    expect(second.project.canvases[0].devices).toEqual(first.project.canvases[0].devices);
    expect(serializeProject(second.project)).toBe(text);
  });

  it('keeps the addresses of the others when the first switch is deleted and the file is written and opened again', () => {
    const first = opened(file());
    const kept = first.devices.slice(1);

    expect(opened(kept).devices.map((d) => d.mac)).toEqual([first.devices[1].mac]);
  });
});

describe('a project file with an address and a setting of spanning tree', () => {
  it('keeps the address as it is written, and writes it between the spanning tree and the ports', () => {
    const { devices } = opened([oldSwitch('dev-0', { mac: 'aa:bb:cc:00:00:01', stp: { enabled: true } })]);
    expect(devices[0].mac).toBe('aa:bb:cc:00:00:01');

    const result = parseProjectFile(projectOf([oldSwitch('dev-0', { mac: 'AA:BB:CC:00:00:01' })]));
    if (!result.ok) throw new Error(result.error);
    const written = JSON.parse(serializeProject(result.project)).canvases[0].devices[0];
    const keys = Object.keys(written);
    expect(keys.indexOf('mac')).toBeGreaterThan(keys.indexOf('position'));
    expect(keys.indexOf('mac')).toBeLessThan(keys.indexOf('portCount'));
  });

  it('an address that is not one is dropped, the switch gets one, and it is a repair', () => {
    const { devices, warnings } = opened([oldSwitch('dev-0', { mac: 'not an address' })]);

    expect(devices[0].mac).toBe('02:00:00:00:00:01');
    expect(warnings).toEqual(['Board “Canvas 1”: 1 incomplete device repaired.']);
  });

  it('off is kept as off, with the mode and the priority', () => {
    const stp = { enabled: false, mode: 'MST', priority: 8192 };
    const { devices, warnings } = opened([oldSwitch('dev-0', { stp })]);

    expect(warnings).toEqual([]);
    expect(devices[0].stp).toEqual(stp);
    const again = parseProjectFile(serializeProject({ ...(parseProjectFile(projectOf([oldSwitch('dev-0', { stp })])) as { project: ProjectFile }).project }));
    if (!again.ok) throw new Error(again.error);
    expect(again.project.canvases[0].devices[0].stp).toEqual(stp);
  });

  it('a setting that cannot be read is repaired: no setting at all, a mode or priority left out, a missing yes or no read as on', () => {
    const cases: Array<[unknown, NetworkDevice['stp'] | undefined]> = [
      ['yes', undefined],
      [{ enabled: false, mode: 'FAST', priority: 'low' }, { enabled: false }],
      [{ mode: 'RSTP' }, { enabled: true, mode: 'RSTP' }],
      [{ enabled: 'no', priority: 4096 }, { enabled: true, priority: 4096 }],
    ];
    for (const [given, expected] of cases) {
      const { devices, warnings } = opened([oldSwitch('dev-0', { stp: given })]);

      expect(devices[0].stp).toEqual(expected);
      expect(warnings).toEqual(['Board “Canvas 1”: 1 incomplete device repaired.']);
    }
  });
});

describe('YAML', () => {
  const sw = (extra: Partial<NetworkDevice> = {}): NetworkDevice =>
    switchWith('sw', [port(1), port(2)], { label: 'SW-1', ...extra });

  it('writes the address of a switch and reads it back', () => {
    const text = generateYaml([sw({ mac: '02:00:00:00:00:AB' })], []);

    expect(text).toContain('mac: "02:00:00:00:00:AB"');
    expect(parseYamlTopology(text).devices[0].mac).toBe('02:00:00:00:00:AB');
  });

  it('writes spanning tree off, and keeps the mode and the priority', () => {
    const text = generateYaml([sw({ mac: '02:00:00:00:00:01', stp: { enabled: false, mode: 'RSTP', priority: 4096 } })], []);

    expect(text).toMatch(/stp:\r?\n\s+enabled: false\r?\n\s+mode: RSTP\r?\n\s+priority: 4096/);
    expect(parseYamlTopology(text).devices[0].stp).toEqual({ enabled: false, mode: 'RSTP', priority: 4096 });
  });

  it('writes spanning tree on as it always did, and a switch that never had it writes no stp', () => {
    const on = generateYaml([sw({ stp: { enabled: true, mode: 'STP', priority: 32768 } })], []);
    expect(on).toMatch(/stp:\r?\n\s+enabled: true\r?\n\s+mode: STP\r?\n\s+priority: 32768/);

    const never = generateYaml([sw({ mac: '02:00:00:00:00:01' })], []);
    expect(never).not.toContain('stp');
    expect(parseYamlTopology(never).devices[0].stp).toBeUndefined();
  });

  it('a file with no address gives each switch one when it is read, the same every time', () => {
    const text = generateYaml([sw(), switchWith('sw2', [port(1)], { label: 'SW-2' })], []);

    const first = parseYamlTopology(text);
    expect(first.devices.map((d) => d.mac)).toEqual(['02:00:00:00:00:01', '02:00:00:00:00:02']);
    expect(first.warnings).toEqual([]);
    expect(parseYamlTopology(text).devices).toEqual(first.devices);
  });

  it('skips the addresses of the cards of the same file', () => {
    const text = generateYaml([sw(), host('pc', '10.0.0.5', '', { label: 'PC', nics: [nic({ mac: '02:00:00:00:00:01' })] })], []);

    expect(parseYamlTopology(text).devices[0].mac).toBe('02:00:00:00:00:02');
  });

  it('reads a setting with no yes or no as on, and off with the priority it keeps', () => {
    const read = (...lines: string[]) =>
      parseYamlTopology(['pixelcake:', '  devices:', '    - name: SW', '      type: Switch', '      stp:', ...lines].join('\n')).devices[0].stp;

    expect(read('        mode: RSTP', '        priority: 8192')).toEqual({ enabled: true, mode: 'RSTP', priority: 8192 });
    expect(read('        enabled: false', '        priority: 8192')).toEqual({ enabled: false, mode: undefined, priority: 8192 });
  });

  it('reads an address written with dashes, and leaves out one that is not an address with a warning', () => {
    const read = (mac: string) =>
      parseYamlTopology(['pixelcake:', '  devices:', '    - name: SW', '      type: Switch', `      mac: "${mac}"`].join('\n'));

    expect(read('aa-bb-cc-00-00-01').devices[0].mac).toBe('AA:BB:CC:00:00:01');
    const bad = read('nope');
    expect(bad.devices[0].mac).toBe('02:00:00:00:00:01');
    expect(bad.warnings).toEqual(['SW: invalid MAC address "nope", left out']);
  });
});

describe('Terraform sketch', () => {
  const sw = (extra: Partial<NetworkDevice> = {}): NetworkDevice =>
    switchWith('sw', [port(1)], { label: 'SW-1', ...extra });

  it('writes the address of a switch', () => {
    expect(generateTerraform([sw({ mac: '02:00:00:00:00:AB' })], [])).toContain('mac      = "02:00:00:00:00:AB"');
  });

  it('writes spanning tree off, with its priority', () => {
    const text = generateTerraform([sw({ stp: { enabled: false, mode: 'RSTP', priority: 4096 } })], []);

    expect(text).toMatch(/stp \{[^}]*enabled\s*=\s*false/);
    expect(text).toMatch(/priority\s*=\s*4096/);
  });

  it('writes spanning tree on as it always did, and none when there was no setting', () => {
    expect(generateTerraform([sw({ stp: { enabled: true, mode: 'RSTP', priority: 32768 } })], [])).toMatch(/stp \{[^}]*enabled\s*=\s*true/);
    expect(generateTerraform([sw()], [])).not.toContain('stp');
  });
});
