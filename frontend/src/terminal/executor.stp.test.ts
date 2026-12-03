/**
 * Spanning tree from the terminal: `show spanning-tree`, `spanning-tree
 * on|off|priority`, the stp line of `show config`, and what `help` says.
 * The drawing is the sample of two sites: three switches in a ring at the
 * head office (SW-Core has priority 4096), one switch at the branch.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COMMAND_REFERENCE, executeCommand } from './executor';
import type { TerminalContext } from './executor';
import { NCL_VERSION } from './types';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { clearHistory, undo } from '@/store/historyStore';
import { setLanguage } from '@/i18n';
import { createRedundancySample } from '@/utils/sampleRedundancy';
import { isSwitchLike } from '@/engine';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const network = () => useNetworkStore.getState();
const presentation = () => usePresentationStore.getState();

/** What a command prints, line by line */
function say(command: string, context: TerminalContext = { deviceLabel: null }): string[] {
  const result = executeCommand(command, context);
  const live = result.liveTrace;
  return [
    ...result.lines.map((l) => l.text),
    ...(live ? [...live.hopLines, ...live.finalLines].map((l) => l.text) : []),
  ];
}

const device = (label: string) => {
  const found = network().devices.find((d) => d.label === label);
  if (!found) throw new Error(`no device "${label}"`);
  return found;
};
const stpOf = (label: string) => device(label).stp;

beforeEach(() => {
  localStorage.clear();
  setLanguage('en');
  presentation().exit();
  network().clearAllDevices();
  network().loadSample(createRedundancySample());
  clearHistory();
});

const INTACT = [
  'SPANNING TREE — one tree for all the VLANs',
  '  SW-Core and SW-Branch are the roots; 1 port is blocked',
  '  root SW-Core: priority 4096, MAC 02:00:00:00:00:01, 3 switches',
  '  root SW-Branch: priority 32768, MAC 02:00:00:00:00:04, 1 switch',
  'SWITCH               PRIORITY  MAC                ROOT COST  ROOT PORT',
  'SW-Core              4096      02:00:00:00:00:01  0          -',
  'SW-Floor-1           32768     02:00:00:00:00:02  20000      port 8',
  'SW-Floor-2           32768     02:00:00:00:00:03  20000      port 8',
  'SW-Branch            32768     02:00:00:00:00:04  0          -',
  'SWITCH               PORT     TOWARDS                      ROLE        STATE       COST',
  'SW-Core              port 1   Srv-File (eth0)              designated  forwarding  20000',
  '                     port 6   SW-Floor-1 (port 8)          designated  forwarding  20000',
  '                     port 7   SW-Floor-2 (port 8)          designated  forwarding  20000',
  '                     port 8   R-HQ (port 1)                designated  forwarding  20000',
  'SW-Floor-1           port 1   PC-HQ-1 (eth0)               designated  forwarding  20000',
  '                     port 7   SW-Floor-2 (port 7)          designated  forwarding  20000',
  '                     port 8   SW-Core (port 6)             root        forwarding  20000',
  'SW-Floor-2           port 1   PC-HQ-2 (eth0)               designated  forwarding  20000',
  '                     port 7   SW-Floor-1 (port 7)          alternate   blocked     20000',
  '                     port 8   SW-Core (port 7)             root        forwarding  20000',
  'SW-Branch            port 1   PC-Branch-1 (eth0)           designated  forwarding  20000',
  '                     port 2   PC-Branch-2 (eth0)           designated  forwarding  20000',
  '                     port 8   R-Branch (port 1)            designated  forwarding  20000',
];

describe('show spanning-tree', () => {
  it('prints the roots, the switches and their ports, in aligned columns', () => {
    expect(say('show spanning-tree')).toEqual(INTACT);
  });

  it('prints one switch: its way to the root, and its ports by number', () => {
    expect(say('show spanning-tree on SW-Floor-2')).toEqual([
      'SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03',
      '  root SW-Core, cost 20000 through port 8',
      '  PORT     TOWARDS                      ROLE        STATE       COST',
      '  port 1   PC-HQ-2 (eth0)               designated  forwarding  20000',
      '  port 7   SW-Floor-1 (port 7)          alternate   blocked     20000',
      '  port 8   SW-Core (port 7)             root        forwarding  20000',
    ]);
    expect(say('show spanning-tree of SW-Core')[1]).toBe('  SW-Core is the root');
  });

  it('is also show stp and show spanning tree, with the device of a `use` context', () => {
    expect(say('show stp')).toEqual(INTACT);
    expect(say('show spanning tree')).toEqual(INTACT);
    expect(say('sh stp SW-Floor-2')).toEqual(say('show spanning-tree SW-Floor-2'));
    expect(say('show stp', { deviceLabel: 'SW-Floor-2' })).toEqual(say('show spanning-tree on SW-Floor-2'));
  });

  it('says in plain words that a router or an end device takes no part in it', () => {
    expect(say('show spanning-tree on R-HQ')).toEqual([
      'R-HQ is a Router, not a switch: spanning tree runs on switches only, and a Router takes no part in it',
    ]);
    expect(say('show spanning-tree on PC-HQ-1')[0]).toContain('PC-HQ-1 is a PC, not a switch');
  });

  it('refuses a device that is not there, with the closest name', () => {
    expect(say('show spanning-tree on SW-Flor-2')[0]).toBe('device not found: "SW-Flor-2"');
  });

  it('says so on a drawing with no switch', () => {
    const keep = network().devices.filter((d) => !isSwitchLike(d)).map((d) => d.id);
    const connections = network().connections.filter((c) => keep.includes(c.source) && keep.includes(c.target));
    network().loadTopology(network().devices.filter((d) => keep.includes(d.id)), connections);
    expect(say('show spanning-tree')).toEqual(['no switch on the drawing: spanning tree runs on switches']);
  });

  it('says so on an empty drawing', () => {
    network().clearAllDevices();
    expect(say('show spanning-tree')).toEqual(['no switch on the drawing: spanning tree runs on switches']);
  });

  it('lists the switches where it is off, and what that does to the tree', () => {
    network().updateDevice(device('SW-Floor-2').id, { stp: { enabled: false, mode: 'RSTP', priority: 32768 } });
    const lines = say('show spanning-tree');
    expect(lines).toContain(
      '  spanning tree is off on SW-Floor-2: none of its ports is blocked'
    );
    expect(lines.some((l) => l.startsWith('SW-Floor-2 '))).toBe(false);
    expect(say('show spanning-tree on SW-Floor-2')).toEqual([
      'SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03',
      '  spanning tree is off on SW-Floor-2: it takes no part in the tree, and none of its ports is blocked',
    ]);
  });

  it('names a storm, in the words the engine gives', () => {
    for (const label of ['SW-Core', 'SW-Floor-1', 'SW-Floor-2']) {
      network().updateDevice(device(label).id, { stp: { enabled: false } });
    }
    const lines = say('show spanning-tree');
    expect(lines).toContain('  loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2');
    expect(lines).toContain('  SW-Branch is the root; no port is blocked');
    // (and the one switch of the loop says it too)
    expect(say('show spanning-tree on SW-Core')).toContain(
      '  loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2'
    );
    expect(say('show spanning-tree on SW-Branch').join('\n')).not.toContain('storm');
  });

  it('names the storm on a switch off the loop that its broadcast reaches, too', () => {
    for (const label of ['SW-Core', 'SW-Floor-1', 'SW-Floor-2']) {
      network().updateDevice(device(label).id, { stp: { enabled: false } });
    }
    const beyond = { ...device('SW-Floor-1'), id: 'beyond', label: 'SW-Beyond', stp: undefined, mac: '02:00:00:00:00:99', ip: '' };
    network().loadTopology(
      [...network().devices, beyond],
      [...network().connections, { id: 'to-beyond', source: device('SW-Core').id, target: 'beyond' }]
    );
    const lines = say('show spanning-tree on SW-Beyond');
    expect(lines).toContain('  SW-Beyond is the root');
    expect(lines).toContain('  loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2');
  });

  it('leaves out the ports of a cable that is not up', () => {
    presentation().enter();
    const core = device('SW-Core').id;
    const cable = network().connections.find(
      (c) => [c.source, c.target].includes(core) && [c.source, c.target].includes(device('SW-Floor-2').id)
    )!;
    presentation().toggleConnectionFailure(cable.id);
    const rows = say('show spanning-tree on SW-Floor-2');
    expect(rows.join('\n')).not.toContain('SW-Core (port 7)');
    expect(rows.join('\n')).toContain('SW-Floor-1 (port 7)          root        forwarding');
  });

  it('is the tree of the drawing as it is now in presentation mode, and says which ports the failures opened', () => {
    presentation().enter();
    expect(say('fail SW-Core')).toEqual(['SW-Core is down']);
    const lines = say('show spanning-tree');
    expect(lines[0]).toBe('SPANNING TREE — one tree for all the VLANs, the drawing as it is now with its failures');
    expect(lines).toContain('  SW-Floor-1 and SW-Branch are the roots; no port is blocked');
    expect(lines).toContain('  down: SW-Core');
    expect(lines).toContain(
      '                     port 7   SW-Floor-1 (port 7)          root        forwarding  20000  (was blocked, open because of the failures)'
    );
    expect(lines.filter((l) => l.includes('open because of the failures'))).toHaveLength(1);
    expect(say('show spanning-tree on SW-Floor-2')).toEqual([
      'SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03',
      '  root SW-Floor-1, cost 20000 through port 7',
      '  PORT     TOWARDS                      ROLE        STATE       COST',
      '  port 1   PC-HQ-2 (eth0)               designated  forwarding  20000',
      '  port 7   SW-Floor-1 (port 7)          root        forwarding  20000  (was blocked, open because of the failures)',
    ]);
    expect(say('show spanning-tree on SW-Core')).toEqual([
      'SW-Core — priority 4096, MAC 02:00:00:00:00:01',
      '  SW-Core is down: it takes no part in the tree',
    ]);
  });

  it('is the intact tree again when the failures are mended or the presentation is left', () => {
    presentation().enter();
    say('fail SW-Core');
    say('repair all');
    expect(say('show spanning-tree')).toEqual(INTACT);
    say('fail SW-Core');
    presentation().exit();
    expect(say('show spanning-tree')).toEqual(INTACT);
  });

  it('does not mark a port opened by a failure on a drawing without failures', () => {
    expect(say('show spanning-tree').join('\n')).not.toContain('open because');
    presentation().enter();
    expect(say('show spanning-tree').join('\n')).not.toContain('open because');
    expect(say('show spanning-tree')[0]).toBe('SPANNING TREE — one tree for all the VLANs');
  });

  it('says that PVST+ and MST change nothing, only when a switch has one of them', () => {
    expect(say('show spanning-tree').join('\n')).not.toContain('mode is kept');
    network().updateDevice(device('SW-Branch').id, { stp: { enabled: true, mode: 'MST', priority: 32768 } });
    expect(say('show spanning-tree')).toContain(
      '  the mode is kept on the switch, but the tree is one for all the VLANs whatever it is'
    );
  });

  it('tells a blocked port from the others by its tone', () => {
    const lines = executeCommand('show spanning-tree on SW-Floor-2', { deviceLabel: null }).lines;
    expect(lines.find((l) => l.text.includes('blocked'))?.tone).toBe('muted');
    expect(lines.find((l) => l.text.includes('root        forwarding'))?.tone).toBe('normal');
  });

  it('leaves the drawing as it was', () => {
    const before = JSON.stringify(network().devices);
    say('show spanning-tree');
    say('show spanning-tree on SW-Core');
    expect(JSON.stringify(network().devices)).toBe(before);
  });
});

describe('show config of a switch', () => {
  it('says whether it takes part, its mode, its priority and its address', () => {
    expect(say('show config SW-Core')).toContain(
      '  stp:      on, RSTP, priority 4096, MAC 02:00:00:00:00:01 — "show spanning-tree SW-Core" for its ports'
    );
    expect(say('show config SW-Floor-2')).toContain(
      '  stp:      on, RSTP, priority 32768, MAC 02:00:00:00:00:03 — "show spanning-tree SW-Floor-2" for its ports'
    );
  });

  it('says it is off, and keeps the mode and the priority it had', () => {
    network().updateDevice(device('SW-Core').id, { stp: { enabled: false, mode: 'PVST+', priority: 8192 } });
    expect(say('show config SW-Core')).toContain(
      '  stp:      off, PVST+, priority 8192, MAC 02:00:00:00:00:01 — "show spanning-tree SW-Core" for its ports'
    );
  });

  it('never says that it is not simulated', () => {
    for (const label of ['SW-Core', 'SW-Floor-1', 'SW-Branch']) {
      expect(say(`show config ${label}`).join('\n')).not.toContain('not simulated');
    }
  });

  it('has no stp line on a device that is not a switch', () => {
    expect(say('show config R-HQ').join('\n')).not.toContain('stp:');
    expect(say('show config PC-HQ-1').join('\n')).not.toContain('stp:');
  });

  it('leaves out the address a switch has none of', () => {
    // (a switch that is given none when it is opened gets one: the drawing here is one that has none)
    const branch = device('SW-Branch');
    useNetworkStore.setState({ devices: network().devices.map((d) => (d.id === branch.id ? { ...d, mac: undefined } : d)) });
    const stp = say('show config SW-Branch').find((l) => l.startsWith('  stp:'))!;
    expect(stp).toMatch(/^ {2}stp: {6}on, RSTP, priority 32768 — /);
  });
});

describe('spanning-tree on | off', () => {
  it('turns it off, keeping the mode and the priority, and says what the tree is now', () => {
    expect(say('spanning-tree off on SW-Floor-2')).toEqual([
      'SW-Floor-2: spanning tree is now off',
      '  now: SW-Core and SW-Branch are the roots; 1 port is blocked',
    ]);
    expect(stpOf('SW-Floor-2')).toEqual({ enabled: false, mode: 'RSTP', priority: 32768 });
    // (the switch that had a setting keeps its own)
    say('spanning-tree off on SW-Core');
    expect(stpOf('SW-Core')).toEqual({ enabled: false, mode: 'RSTP', priority: 4096 });
  });

  it('keeps a mode the window set', () => {
    network().updateDevice(device('SW-Core').id, { stp: { enabled: true, mode: 'MST', priority: 8192 } });
    say('spanning-tree off on SW-Core');
    expect(stpOf('SW-Core')).toEqual({ enabled: false, mode: 'MST', priority: 8192 });
    say('spanning-tree on SW-Core');
    expect(stpOf('SW-Core')).toEqual({ enabled: true, mode: 'MST', priority: 8192 });
  });

  it('turns it on again as the window of the switch does: the setting stays, on', () => {
    say('spanning-tree off on SW-Floor-2');
    expect(say('spanning-tree on SW-Floor-2')).toEqual([
      'SW-Floor-2: spanning tree is now on',
      '  now: SW-Core and SW-Branch are the roots; 1 port is blocked',
    ]);
    expect(stpOf('SW-Floor-2')).toEqual({ enabled: true, mode: 'RSTP', priority: 32768 });
    expect(say('show spanning-tree')).toEqual(INTACT);
  });

  it('says when it is as asked already, and writes nothing', () => {
    expect(say('spanning-tree on SW-Floor-2')).toEqual(['SW-Floor-2: spanning tree is on already']);
    expect(stpOf('SW-Floor-2')).toBeUndefined();
    say('spanning-tree off SW-Floor-2');
    expect(say('spanning-tree off on SW-Floor-2')).toEqual(['SW-Floor-2: spanning tree is off already']);
  });

  it('names the root that changed, when it does', () => {
    expect(say('spanning-tree off on SW-Core')).toEqual([
      'SW-Core: spanning tree is now off',
      '  now: SW-Floor-1 and SW-Branch are the roots (was SW-Core and SW-Branch); 1 port is blocked',
    ]);
  });

  it('warns of the storm that turning it off leaves, and not before', () => {
    expect(say('spanning-tree off on SW-Floor-1').join('\n')).not.toContain('storm');
    expect(say('spanning-tree off on SW-Floor-2').join('\n')).not.toContain('storm');
    expect(say('spanning-tree off on SW-Core')).toEqual([
      'SW-Core: spanning tree is now off',
      '  now: SW-Branch is the root (was SW-Core and SW-Branch); no port is blocked',
      '  warning: loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2',
    ]);
    // turning it on again takes the storm away
    expect(say('spanning-tree on SW-Core').join('\n')).not.toContain('storm');
  });

  it('is also written stp, and spanning tree in two words', () => {
    expect(say('stp off on SW-Floor-2')[0]).toBe('SW-Floor-2: spanning tree is now off');
    expect(say('spanning tree on SW-Floor-2')[0]).toBe('SW-Floor-2: spanning tree is now on');
  });

  it('acts on the device of a `use` context', () => {
    expect(say('spanning-tree off', { deviceLabel: 'SW-Floor-2' })[0]).toBe('SW-Floor-2: spanning tree is now off');
    expect(stpOf('SW-Floor-2')?.enabled).toBe(false);
  });

  it('refuses a device that is not a switch, and changes nothing', () => {
    expect(say('spanning-tree off on R-HQ')).toEqual([
      'R-HQ is a Router, not a switch: spanning tree runs on switches only',
    ]);
    expect(say('spanning-tree priority 4096 on PC-HQ-1')[0]).toContain('PC-HQ-1 is a PC, not a switch');
    expect(device('R-HQ').stp).toBeUndefined();
  });

  it('asks for a device when there is none, and for the closest name when there is none like it', () => {
    expect(say('spanning-tree off')[0]).toContain('specify a device: "spanning-tree on|off|priority <n> on <switch>"');
    expect(say('spanning-tree off on SW-Flor-2')[0]).toBe('device not found: "SW-Flor-2"');
  });
});

describe('spanning-tree priority', () => {
  it('sets it, and says which switch is the root now', () => {
    expect(say('spanning-tree priority 0 on SW-Floor-2')).toEqual([
      'SW-Floor-2: bridge priority is now 0',
      '  now: SW-Floor-2 and SW-Branch are the roots (was SW-Core and SW-Branch); 1 port is blocked',
    ]);
    expect(stpOf('SW-Floor-2')).toEqual({ enabled: true, mode: 'RSTP', priority: 0 });
  });

  it('says nothing about the roots when they stay as they were', () => {
    expect(say('spanning-tree priority 8192 on SW-Floor-2')).toEqual([
      'SW-Floor-2: bridge priority is now 8192',
      '  now: SW-Core and SW-Branch are the roots; 1 port is blocked',
    ]);
  });

  it('takes the sixteen values, from 0 to 61440', () => {
    for (let step = 0; step <= 15; step++) {
      const value = step * 4096;
      if (value === 32768) continue;
      expect(say(`spanning-tree priority ${value} on SW-Floor-2`)[0]).toBe(`SW-Floor-2: bridge priority is now ${value}`);
      expect(stpOf('SW-Floor-2')?.priority).toBe(value);
    }
  });

  it('refuses the rest, with the two values nearest to it, and writes nothing', () => {
    const refused = (value: number) => say(`spanning-tree priority ${value} on SW-Floor-2`);
    expect(refused(5000)).toEqual([
      '5000 is not a bridge priority: it is a multiple of 4096, from 0 to 61440',
      '  the nearest are 4096 and 8192',
    ]);
    expect(refused(1)[1]).toBe('  the nearest are 0 and 4096');
    expect(refused(4095)[1]).toBe('  the nearest are 0 and 4096');
    expect(refused(4097)[1]).toBe('  the nearest are 4096 and 8192');
    expect(refused(61439)[1]).toBe('  the nearest are 57344 and 61440');
    expect(refused(61441)[1]).toBe('  the nearest are 57344 and 61440');
    expect(refused(100000)[1]).toBe('  the nearest are 57344 and 61440');
    expect(stpOf('SW-Floor-2')).toBeUndefined();
  });

  it('says when it is the priority already, also when nobody ever set one', () => {
    expect(say('spanning-tree priority 4096 on SW-Core')).toEqual(['SW-Core: the bridge priority is 4096 already']);
    expect(say('spanning-tree priority 32768 on SW-Floor-2')).toEqual([
      'SW-Floor-2: the bridge priority is 32768 already',
    ]);
    expect(stpOf('SW-Floor-2')).toBeUndefined();
  });

  it('keeps it off on a switch where it is off, and says the priority counts when it is turned on', () => {
    say('spanning-tree off on SW-Floor-2');
    expect(say('spanning-tree priority 4096 on SW-Floor-2')).toEqual([
      'SW-Floor-2: bridge priority is now 4096',
      '  spanning tree is off on SW-Floor-2: the priority counts when it is turned on',
    ]);
    expect(stpOf('SW-Floor-2')).toEqual({ enabled: false, mode: 'RSTP', priority: 4096 });
    say('spanning-tree on SW-Floor-2');
    expect(stpOf('SW-Floor-2')).toEqual({ enabled: true, mode: 'RSTP', priority: 4096 });
  });

  it('keeps the mode of the switch', () => {
    network().updateDevice(device('SW-Core').id, { stp: { enabled: true, mode: 'PVST+', priority: 4096 } });
    say('spanning-tree priority 0 on SW-Core');
    expect(stpOf('SW-Core')).toEqual({ enabled: true, mode: 'PVST+', priority: 0 });
  });

  it('is shown by show config and show spanning-tree afterwards', () => {
    say('spanning-tree priority 0 on SW-Floor-2');
    expect(say('show config SW-Floor-2').join('\n')).toContain('on, RSTP, priority 0, MAC 02:00:00:00:00:03');
    expect(say('show spanning-tree on SW-Floor-2')[0]).toBe('SW-Floor-2 — priority 0, MAC 02:00:00:00:00:03');
    expect(say('show spanning-tree on SW-Floor-2')[1]).toBe('  SW-Floor-2 is the root');
  });

  it('refuses a word that is no number, with what it takes', () => {
    const lines = say('spanning-tree priority high on SW-Core');
    expect(lines[0]).toBe('unknown command: "spanning-tree priority high on SW-Core"');
    expect(lines[1]).toContain('a priority is a number, got "high"');
  });
});

describe('spanning-tree in presentation mode', () => {
  it('works, on the drawing with its failures, and leaves the failures alone', () => {
    presentation().enter();
    say('fail SW-Core');
    expect(say('spanning-tree priority 0 on SW-Floor-2')).toEqual([
      'SW-Floor-2: bridge priority is now 0',
      '  now: SW-Floor-2 and SW-Branch are the roots (was SW-Floor-1 and SW-Branch); no port is blocked',
    ]);
    expect(stpOf('SW-Floor-2')?.priority).toBe(0);
    expect(presentation().failedDevices).toEqual([device('SW-Core').id]);
    expect(say('spanning-tree off on SW-Floor-2')).toEqual([
      'SW-Floor-2: spanning tree is now off',
      '  now: SW-Floor-1 and SW-Branch are the roots (was SW-Floor-2 and SW-Branch); no port is blocked',
    ]);
  });

  it('does not take the drawing out of the failures, nor writes them into it', () => {
    presentation().enter();
    say('fail SW-Core');
    say('spanning-tree priority 0 on SW-Floor-2');
    expect(JSON.stringify(network().devices)).not.toContain('failures');
  });
});

describe('spanning-tree and undo', () => {
  it('is taken back like any other edit of the drawing', () => {
    say('spanning-tree off on SW-Floor-2');
    expect(stpOf('SW-Floor-2')?.enabled).toBe(false);
    expect(undo()).toBe(true);
    expect(stpOf('SW-Floor-2')).toBeUndefined();
    expect(say('show spanning-tree')).toEqual(INTACT);
  });

  it('takes back a priority, to the one before', () => {
    say('spanning-tree priority 0 on SW-Floor-2');
    expect(undo()).toBe(true);
    expect(stpOf('SW-Floor-2')).toBeUndefined();
    expect(device('SW-Core').stp?.priority).toBe(4096);
  });

  it('marks the project as changed, as the window does', () => {
    network().markSaved?.();
    say('spanning-tree off on SW-Floor-2');
    expect(network().hasUnsavedChanges).toBe(true);
  });
});

describe('what spanning tree does to a question', () => {
  it('a ping across a ring where it is off on every switch says it is a storm', () => {
    for (const label of ['SW-Core', 'SW-Floor-1', 'SW-Floor-2']) say(`spanning-tree off on ${label}`);
    const lines = say('ping PC-HQ-2 from PC-HQ-1').join('\n');
    expect(lines).toContain('loop without spanning tree: broadcast storm');
  });

  it('and answers again when it is turned back on', () => {
    for (const label of ['SW-Core', 'SW-Floor-1', 'SW-Floor-2']) say(`spanning-tree off on ${label}`);
    say('spanning-tree on SW-Core');
    expect(say('ping PC-HQ-2 from PC-HQ-1').join('\n')).toContain('Reply from');
  });
});

describe('help', () => {
  it('names the version of the language', () => {
    expect(NCL_VERSION).toBe('0.7');
    expect(say('help')[0]).toContain('NCL v0.7');
  });

  it('lists both commands of spanning tree', () => {
    const lines = say('help').join('\n');
    expect(lines).toContain('show spanning-tree [[of] <switch>]');
    expect(lines).toContain('spanning-tree on|off|priority <n> on <switch>');
    expect(COMMAND_REFERENCE.filter(([syntax]) => syntax.includes('spanning-tree'))).toHaveLength(2);
  });

  it('answers help spanning-tree, help stp and help spanning tree with the two lines', () => {
    const wanted = say('help spanning-tree');
    expect(wanted).toHaveLength(2);
    expect(say('help stp')).toEqual(wanted);
    expect(say('help spanning tree')).toEqual(wanted);
    expect(say('? STP')).toEqual(wanted);
  });
});
