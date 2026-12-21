/**
 * The animation of a flow that fails with an ICMP error: its own way, then
 * the way of the error from the router back to the sender, on the network of
 * the documentation (documentation/fixtures/building-router-on-a-stick).
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { icmpAnimation, planAndEvaluateFlow } from '@/engine';
import type { FlowResult } from '@/engine';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { liveTopology } from '@/utils/liveTopology';
import { parseProjectFile } from '@/utils/projectFile';
import fixtureText from '../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';
import { flowAnimation, icmpStart } from './errorTrip';

const network = () => useNetworkStore.getState();
const id = (label: string) => network().devices.find((d) => d.label === label)!.id;
const labels = (path: string[]) => path.map((deviceId) => network().devices.find((d) => d.id === deviceId)!.label);

/** The drawing of the documentation, with the port of R-1 that leads to the Internet switched off */
function internetPortOff() {
  const router = network().devices.find((d) => d.label === 'R-1')!;
  network().updateDevice(router.id, {
    ports: router.ports?.map((port) => (port.id === 2 ? { ...port, enabled: false } : port)),
  });
}

function ping(from: string, to: string): FlowResult {
  return planAndEvaluateFlow('ping', id(from), id(to), liveTopology(), { emailMode: 'auto' });
}

beforeEach(() => {
  usePresentationStore.getState().exit();
  usePresentationStore.getState().repairAll();
  localStorage.clear();
  network().clearAllDevices();
  const parsed = parseProjectFile(fixtureText);
  if (!parsed.ok) throw new Error('the fixture does not open');
  const [canvas] = parsed.project.canvases;
  network().loadTopology(canvas.devices, canvas.connections);
});

describe('flowAnimation', () => {
  it('is the flow itself when it works', () => {
    const flow = ping('PC-3', 'Server-1');
    expect(flow.verdict).toBe('success');
    const animation = flowAnimation(flow);
    expect(animation).toEqual({ path: flow.animationPath, links: flow.animationLinks, icmpFrom: null });
    expect(animation.path).toBe(flow.animationPath);
    expect(icmpStart(flow)).toBeNull();
  });

  it('is the flow itself when it fails and nobody answers (a cut cable at the sender)', () => {
    network().removeConnection(network().connections.find((c) => c.source === id('PC-3') || c.target === id('PC-3'))!.id);
    const flow = ping('PC-3', 'Server-1');
    expect(flow.verdict).not.toBe('success');
    expect(flow.icmp).toBeUndefined();
    expect(flowAnimation(flow).icmpFrom).toBeNull();
  });

  it('goes on with the error from the router back to the sender, which starts where the packet stopped', () => {
    internetPortOff();
    const flow = ping('PC-3', 'Internet');
    expect(flow.verdict).toBe('blocked');
    expect(flow.icmp?.kind).toBe('net-unreachable');

    const animation = flowAnimation(flow);
    // PC-3 → SW-1 → R-1 (dropped there), then R-1 → SW-1 → PC-3
    expect(labels(flow.animationPath)).toEqual(['PC-3', 'SW-1', 'R-1']);
    expect(labels(animation.path)).toEqual(['PC-3', 'SW-1', 'R-1', 'SW-1', 'PC-3']);
    expect(animation.icmpFrom).toBe(2);
    expect(animation.links).toHaveLength(animation.path.length - 1);
    expect(animation.links.every((link) => link !== '')).toBe(true);
    // the error's own cables are the ones back (R-1 has no cable of its own past the switch)
    expect(animation.links.slice(2)).toEqual(icmpAnimation(flow).links);
    expect(icmpStart(flow)).toBe(2);
  });

  it('starts the error as a new stretch when the packet went on past the router', () => {
    // the server is down: the packet crosses R-1 and SW-1 and nobody answers at the end
    usePresentationStore.getState().enter();
    usePresentationStore.getState().toggleDeviceFailure(id('Server-1'));
    const flow = ping('PC-3', 'Server-1');
    expect(flow.verdict).not.toBe('success');
    expect(flow.icmp?.kind).toBe('host-unreachable');
    const animation = flowAnimation(flow);
    const start = animation.icmpFrom!;
    expect(animation.path[start]).toBe(id('R-1'));
    expect(animation.path.slice(0, flow.animationPath.length)).toEqual(flow.animationPath);
    // the stretch between where the packet stopped and the router has no cable named
    if (flow.animationPath[flow.animationPath.length - 1] !== id('R-1')) {
      expect(animation.links[start - 1]).toBe('');
      expect(start).toBe(flow.animationPath.length);
    } else {
      expect(start).toBe(flow.animationPath.length - 1);
    }
    expect(animation.path[animation.path.length - 1]).toBe(id('PC-3'));
  });
});
