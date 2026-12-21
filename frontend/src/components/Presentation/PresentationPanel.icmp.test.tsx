/**
 * PresentationPanel — the ICMP error a router sends back about a dropped
 * packet: one more block in the answer, the error animated after the flow,
 * and nothing more when no router answers. On the network of the
 * documentation (documentation/fixtures/building-router-on-a-stick), and on
 * a chain of two routers where the second has no way back.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { parseProjectFile } from '@/utils/projectFile';
import { answerIcmp } from '@/utils/presentation';
import { flowAnimation } from '@/utils/errorTrip';
import { planAndEvaluateFlow } from '@/engine';
import { setLanguage } from '@/i18n';
import { liveTopology } from '@/utils/liveTopology';
import { device, host, link, port, route, switchWith } from '@/test/networkFixtures';
import fixtureText from '../../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';
import PresentationPanel from './PresentationPanel';

const network = () => useNetworkStore.getState();
const presentation = () => usePresentationStore.getState();
const simulation = () => useSimulationStore.getState();
const id = (label: string) => {
  const found = network().devices.find((d) => d.label === label);
  if (!found) throw new Error(`no device "${label}"`);
  return found.id;
};

beforeEach(() => {
  localStorage.clear();
  presentation().exit();
  presentation().repairAll();
  simulation().resetSimulation();
  network().clearAllDevices();
  const parsed = parseProjectFile(fixtureText);
  if (!parsed.ok) throw new Error('the fixture does not open');
  const [canvas] = parsed.project.canvases;
  network().loadTopology(canvas.devices, canvas.connections);
  presentation().enter();
});

/** Server-1 is down: the packet gets to R-1, which forwards it and finds nobody */
function serverDown() {
  presentation().toggleDeviceFailure(id('Server-1'));
}

describe('PresentationPanel — the error message', () => {
  it('shows no error message when the question gets its answer', () => {
    render(<PresentationPanel />);
    act(() => presentation().ask(id('PC-3'), id('Server-1')));
    expect(screen.getByRole('status')).toHaveTextContent('Arriva');
    expect(screen.queryByTestId('presentation-icmp')).toBeNull();
    expect(simulation().icmpFrom).toBeNull();
  });

  it('shows what the router tells the sender, with the steps back, when nobody answers at the end', () => {
    serverDown();
    render(<PresentationPanel />);
    act(() => presentation().ask(id('PC-3'), id('Server-1')));

    const block = within(screen.getByTestId('presentation-icmp'));
    expect(block.getByRole('heading', { name: 'Messaggio di errore: host irraggiungibile' })).toBeInTheDocument();
    expect(block.getByText('Da R-1 (192.168.20.1) a PC-3')).toBeInTheDocument();
    // from the router, back through the switch, to the sender
    expect(block.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('R-1'), expect.stringContaining('SW-1'), expect.stringContaining('PC-3')])
    );
    expect(block.queryByText(/non arriva/)).toBeNull();
  });

  it('ties each step of the error to the place the board plays it, from the router on', () => {
    serverDown();
    const flow = planAndEvaluateFlow('ping', id('PC-3'), id('Server-1'), liveTopology(), { emailMode: 'auto' });
    const { path, icmpFrom } = flowAnimation(flow);
    // the packet went on past R-1 to SW-1 before it was dropped: the error is a stretch of its own, from R-1,
    // after the flow's last stop, not at it
    expect(flow.animationPath.map((deviceId) => network().devices.find((d) => d.id === deviceId)?.label)).toEqual([
      'PC-3',
      'SW-1',
      'R-1',
      'SW-1',
    ]);
    expect(icmpFrom).toBe(flow.animationPath.length);
    expect(path[icmpFrom!]).toBe(id('R-1'));
    const steps = answerIcmp(flow, (deviceId) => deviceId)?.steps ?? [];
    expect(steps.map((step) => step.deviceId)).toEqual(path.slice(icmpFrom!));
    expect(steps.map((step) => step.animationIndex)).toEqual(steps.map((_, index) => icmpFrom! + index));
  });

  it('the verdict and the summary are what they were: the packet does not arrive', () => {
    serverDown();
    render(<PresentationPanel />);
    act(() => presentation().ask(id('PC-3'), id('Server-1')));
    expect(screen.getByRole('status')).toHaveClass('tone-ko');
  });

  it('animates the error after the flow, from the router on, in one run', () => {
    serverDown();
    render(<PresentationPanel />);
    act(() => presentation().ask(id('PC-3'), id('Server-1')));
    expect(simulation().isRunning).toBe(true);
    const { path, icmpFrom } = simulation();
    expect(icmpFrom).not.toBeNull();
    expect(path[icmpFrom!]).toBe(id('R-1'));
    expect(path[path.length - 1]).toBe(id('PC-3'));
  });

  it('says it when the error message does not get back, with the reason of the engine', () => {
    serverDown();
    const flow = planAndEvaluateFlow('ping', id('PC-3'), id('Server-1'), liveTopology(), { emailMode: 'auto' });
    const stopped = {
      ...flow,
      icmp: {
        ...flow.icmp!,
        trace: {
          ...flow.icmp!.trace,
          verdict: 'blocked' as const,
          failureReason: 'a firewall drops it',
          hops: flow.icmp!.trace.hops.slice(0, 2),
        },
      },
    };
    const block = answerIcmp(stopped, (deviceId) => network().devices.find((d) => d.id === deviceId)?.label ?? deviceId);
    expect(block?.arrived).toBe(false);
    expect(block?.stop).toEqual({ text: 'Il messaggio di errore non arriva a PC-3.', reason: 'a firewall drops it' });
    expect(block?.title).toBe('Messaggio di errore: host irraggiungibile');
  });

  it('says where the error message ends when it is delivered short of the sender, not why the packet was dropped', () => {
    serverDown();
    const flow = planAndEvaluateFlow('ping', id('PC-3'), id('Server-1'), liveTopology(), { emailMode: 'auto' });
    expect(flow.failureReason).toBeTruthy();
    const labelOf = (deviceId: string) => network().devices.find((d) => d.id === deviceId)?.label ?? deviceId;
    // a way delivered short of the sender, at a device that took the address for its own: the engine gives no reason
    const short = {
      ...flow,
      icmp: { ...flow.icmp!, trace: { ...flow.icmp!.trace, hops: flow.icmp!.trace.hops.slice(0, -1) } },
    };
    expect(short.icmp.trace.verdict).toBe('success');
    expect(short.icmp.trace.failureReason).toBeUndefined();
    expect(short.icmp.trace.hops.map((hop) => hop.label)).toEqual(['R-1', 'SW-1']);

    const block = answerIcmp(short, labelOf);
    expect(block?.arrived).toBe(false);
    expect(block?.stop).toEqual({ text: 'Il messaggio di errore non arriva a PC-3.', reason: 'Si ferma su SW-1.' });
    setLanguage('en');
    expect(answerIcmp(short, labelOf)?.stop).toEqual({
      text: 'The error message does not reach PC-3.',
      reason: 'It stops at SW-1.',
    });

    // a way dropped with no reason given: that is said, and the packet's own reason is not borrowed
    const unexplained = { ...short, icmp: { ...short.icmp, trace: { ...short.icmp.trace, verdict: 'blocked' as const } } };
    expect(answerIcmp(unexplained, labelOf)?.stop?.reason).toBe('unknown reason');
  });
});

/**
 * PC-1 ─ R1 ─ R2 ─ SW-1 ─ PC-2       192.168.10.0/24 | 10.0.0.0/24 | 192.168.30.0/24
 *
 * R1 routes to PC-2's network through R2; R2 has no route back to PC-1's
 */
function noWayBack() {
  // (as they are: loading a drawing would give the devices new ids)
  useNetworkStore.setState({
    devices: [
      host('pc1', '192.168.10.11', '192.168.10.1', { label: 'PC-1' }),
      device({
        id: 'r1',
        label: 'R1',
        type: 'Router',
        ip: '192.168.10.1',
        ports: [port(1, { ip: '192.168.10.1' }), port(2, { ip: '10.0.0.1' })],
        routes: [route('192.168.30.0/24', '10.0.0.2')],
      }),
      device({
        id: 'r2',
        label: 'R2',
        type: 'Router',
        ip: '10.0.0.2',
        ports: [port(1, { ip: '10.0.0.2' }), port(2, { ip: '192.168.30.1' })],
      }),
      switchWith('sw1', [port(1), port(2)], { label: 'SW-1' }),
      host('pc2', '192.168.30.11', '192.168.30.1', { label: 'PC-2' }),
    ],
    connections: [
      link('pc1', 'r1', { sourceNic: 'nic-1', targetPort: 1 }),
      link('r1', 'r2', { sourcePort: 2, targetPort: 1 }),
      link('r2', 'sw1', { sourcePort: 2, targetPort: 1 }),
      link('sw1', 'pc2', { sourcePort: 2, targetNic: 'nic-1' }),
    ],
  });
}

describe('PresentationPanel — an error message that never leaves its router', () => {
  it('puts its step at the last stop of the flow, when the error happens, so it is not left waiting', () => {
    noWayBack();
    // the packet goes past R2 and is dropped on SW-1; R2 has no way back for the error
    presentation().toggleConnectionFailure('sw1--pc2');
    const flow = planAndEvaluateFlow('ping', 'pc1', 'pc2', liveTopology(), { emailMode: 'auto' });
    expect(flow.animationPath).toEqual(['pc1', 'r1', 'r2', 'sw1']);
    expect(flow.icmp?.trace.hops.map((hop) => hop.deviceId)).toEqual(['r2']);
    // nothing of the error is drawn after the flow
    expect(flowAnimation(flow).icmpFrom).toBeNull();
    const steps = answerIcmp(flow, (deviceId) => deviceId)?.steps;
    expect(steps?.map(({ deviceId, animationIndex, status }) => ({ deviceId, animationIndex, status }))).toEqual([
      { deviceId: 'r2', animationIndex: 3, status: 'blocked' },
    ]);

    render(<PresentationPanel />);
    act(() => presentation().ask('pc1', 'pc2'));
    expect(simulation().isRunning).toBe(true);
    expect(simulation().path).toEqual(['pc1', 'r1', 'r2', 'sw1']);
    const row = () => within(screen.getByTestId('presentation-icmp')).getByRole('listitem');
    // the packet goes past R2: the error is not there yet
    act(() => {
      simulation().setCurrentHop(1);
      simulation().setActiveDevice('r2');
    });
    expect(row()).toHaveClass('pending');
    // the packet has come to its last stop, on SW-1: now R2 sends the error, which goes no further
    act(() => {
      simulation().setCurrentHop(2);
      simulation().setActiveDevice('sw1');
    });
    expect(row()).toHaveTextContent('R2');
    expect(row()).not.toHaveClass('pending');
    expect(row()).toHaveClass('current');
  });
});
