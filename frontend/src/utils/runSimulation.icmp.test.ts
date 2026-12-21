/**
 * runFlowSimulation — a question that fails with an ICMP error: the packet
 * goes as far as it goes, then the error goes back to the sender, in the same
 * run; the answer on the canvas is where the packet was dropped.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toast } from 'sonner';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { parseProjectFile } from './projectFile';
import { runFlowSimulation } from './runSimulation';
import fixtureText from '../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const network = () => useNetworkStore.getState();
const simulation = () => useSimulationStore.getState();
const id = (label: string) => network().devices.find((d) => d.label === label)!.id;

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  localStorage.clear();
  usePresentationStore.getState().exit();
  usePresentationStore.getState().repairAll();
  simulation().resetSimulation();
  network().clearAllDevices();
  const parsed = parseProjectFile(fixtureText);
  if (!parsed.ok) throw new Error('the fixture does not open');
  const [canvas] = parsed.project.canvases;
  network().loadTopology(canvas.devices, canvas.connections);
});

describe('runFlowSimulation — the error going back', () => {
  it('sends the error back after the packet, and says where the packet was dropped', () => {
    // the Internet port of R-1 is switched off: R-1 has no way out, and says so to PC-3
    const router = network().devices.find((d) => d.label === 'R-1')!;
    network().updateDevice(router.id, {
      ports: router.ports?.map((port) => (port.id === 2 ? { ...port, enabled: false } : port)),
    });

    expect(runFlowSimulation(id('PC-3'), id('Internet'), 'ping')).toBe(true);

    const { path, icmpFrom, outcome } = simulation();
    expect(path).toEqual(['PC-3', 'SW-1', 'R-1', 'SW-1', 'PC-3'].map(id));
    expect(icmpFrom).toBe(2);
    expect(outcome).toEqual({ arrives: false, deviceId: id('R-1') });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('a question that works has no error in its run', () => {
    expect(runFlowSimulation(id('PC-3'), id('Server-1'), 'ping')).toBe(true);
    expect(simulation().icmpFrom).toBeNull();
  });
});
