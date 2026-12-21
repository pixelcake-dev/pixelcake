/**
 * PresentationPanel — the ICMP error a router sends back about a dropped
 * packet: one more block in the answer, the error animated after the flow,
 * and nothing more when no router answers. On the network of the
 * documentation (documentation/fixtures/building-router-on-a-stick).
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { parseProjectFile } from '@/utils/projectFile';
import { answerIcmp } from '@/utils/presentation';
import { planAndEvaluateFlow } from '@/engine';
import { liveTopology } from '@/utils/liveTopology';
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
});
