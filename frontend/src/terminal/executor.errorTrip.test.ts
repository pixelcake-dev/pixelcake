/**
 * The animation a terminal command hands to the board when its flow fails
 * with an ICMP error: the packet goes as far as it goes, then the error goes
 * back to the sender, the same run the simulation panel shows
 * (utils/errorTrip, flowAnimation). The network is the one of the
 * documentation (documentation/fixtures/building-router-on-a-stick); the
 * name lookup in front of a ping is tried on the company sample.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeCommand } from './executor';
import type { LiveTrace } from './executor';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { setLanguage } from '@/i18n';
import { planAndEvaluateFlow } from '@/engine';
import { flowAnimation } from '@/utils/errorTrip';
import { liveTopology } from '@/utils/liveTopology';
import { parseProjectFile } from '@/utils/projectFile';
import { createCompanySample } from '@/utils/sampleCompany';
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

const idOf = (label: string) => network().devices.find((d) => d.label === label)!.id;
const labelOf = (id: string) => network().devices.find((d) => d.id === id)?.label ?? id;
const live = (command: string): LiveTrace => {
  const result = executeCommand(command, { deviceLabel: null });
  expect(result.liveTrace, command).toBeDefined();
  return result.liveTrace!;
};
/** What the simulation panel animates for the same question */
const panel = (model: 'ping' | 'web', from: string, to: string) =>
  flowAnimation(planAndEvaluateFlow(model, idOf(from), idOf(to), liveTopology()));

beforeEach(() => {
  localStorage.clear();
  setLanguage('en');
  usePresentationStore.getState().exit();
  loadFixture();
});

describe('the board run of a terminal question that fails with an ICMP error', () => {
  it('host unreachable: the ping goes to the drop, then the error goes back from R-1 to PC-3', () => {
    executeCommand('interface eth0 down on Server-1', { deviceLabel: null });
    const trace = live('ping Server-1 from PC-3');
    const expected = panel('ping', 'PC-3', 'Server-1');

    expect(trace.animationPath).toEqual(expected.path);
    expect(trace.animationLinks).toEqual(expected.links);
    expect(trace.icmpFrom).toBe(expected.icmpFrom);
    // PC-3, SW-1, R-1, SW-1, Server-1 (whose card refuses it), then the error: R-1, SW-1, PC-3
    expect(trace.animationPath.map(labelOf)).toEqual([
      'PC-3',
      'SW-1',
      'R-1',
      'SW-1',
      'Server-1',
      'R-1',
      'SW-1',
      'PC-3',
    ]);
    expect(trace.icmpFrom).toBe(5);
    // (no cable from where the flow stopped to the router: the error is a new stretch)
    expect(trace.animationLinks![4]).toBe('');
    expect(trace.animationLinks).toHaveLength(trace.animationPath.length - 1);
  });

  it('net unreachable: the error starts on the router the ping stopped on', () => {
    network().updateDevice(idOf('R-1'), { gateway: '10.9.9.9' });
    network().updateDevice(idOf('R-1'), {
      ports: network()
        .devices.find((d) => d.label === 'R-1')!
        .ports!.map((p) => (p.id === 1 ? { ...p, subinterfaces: p.subinterfaces!.filter((s) => s.vlan !== 30) } : p)),
    });
    const trace = live('ping Server-1 from PC-3');
    const expected = panel('ping', 'PC-3', 'Server-1');

    expect(trace.animationPath).toEqual(expected.path);
    expect(trace.icmpFrom).toBe(expected.icmpFrom);
    expect(trace.animationPath.map(labelOf)).toEqual(['PC-3', 'SW-1', 'R-1', 'SW-1', 'PC-3']);
    expect(trace.icmpFrom).toBe(2);
    expect(labelOf(trace.animationPath[trace.icmpFrom!])).toBe('R-1');
  });

  it('a whole exchange (browse) that fails with an error carries it too', () => {
    executeCommand('interface eth0 down on Server-1', { deviceLabel: null });
    const trace = live('browse Server-1 from PC-3');
    const expected = panel('web', 'PC-3', 'Server-1');

    expect(expected.icmpFrom).not.toBeNull();
    expect(trace.animationPath).toEqual(expected.path);
    expect(trace.animationLinks).toEqual(expected.links);
    expect(trace.icmpFrom).toBe(expected.icmpFrom);
  });

  it('a ping that arrives has no error, and its run is the flow alone', () => {
    const trace = live('ping Server-1 from PC-3');
    const flow = planAndEvaluateFlow('ping', idOf('PC-3'), idOf('Server-1'), liveTopology());
    expect(trace.icmpFrom ?? null).toBeNull();
    expect(trace.animationPath).toEqual(flow.animationPath);
    expect(trace.animationLinks).toEqual(flow.animationLinks);
  });

  it('a firewall that drops without a word sends no error: nothing comes back', () => {
    network().clearAllDevices();
    network().loadSample(createPerimeterSample());
    const trace = live('ping Web-Public from Remote-PC');
    const flow = planAndEvaluateFlow('ping', idOf('Remote-PC'), idOf('Web-Public'), liveTopology());
    expect(flow.icmp).toBeUndefined();
    expect(trace.icmpFrom ?? null).toBeNull();
    expect(trace.animationPath).toEqual(flow.animationPath);
  });

  it('after a name lookup, the place of the error moves along with the stretches of the lookup', () => {
    // (the company sample is drawn in the language of the interface: its names are the Italian ones)
    setLanguage('it');
    network().clearAllDevices();
    const sample = createCompanySample();
    network().loadTopology(sample.devices, sample.connections);
    executeCommand('interface eth0 down on Web-Gestionale', { deviceLabel: null });

    const typed = live('ping 192.168.30.30 from PC-Vendite');
    const named = live('ping gestionale.azienda.example from PC-Vendite');

    expect(typed.icmpFrom).not.toBeNull();
    expect(typed.icmpFrom).toBeTypeOf('number');
    const hops = named.lookup!.hops;
    expect(hops).toBe(10);
    expect(named.animationPath.slice(hops)).toEqual(typed.animationPath);
    expect(named.animationLinks!.slice(hops)).toEqual(typed.animationLinks);
    expect(named.icmpFrom).toBe(typed.icmpFrom! + hops);
    // the device the error starts from is the same in both runs
    expect(named.animationPath[named.icmpFrom!]).toBe(typed.animationPath[typed.icmpFrom!]);
    expect(named.finalLines).toEqual(typed.finalLines);
  });
});
