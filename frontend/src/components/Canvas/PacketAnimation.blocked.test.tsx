/**
 * The packet and spanning tree: between two switches joined by two cables,
 * one of them blocked, the packet takes the other, whichever is drawn first.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { link, port, switchWith } from '@/test/networkFixtures';
import PacketAnimation from './PacketAnimation';

vi.mock('reactflow', async importOriginal => ({
  ...(await importOriginal<typeof import('reactflow')>()),
  useReactFlow: () => ({
    getNode: (id: string) => ({ id, position: { x: id === 'y' ? 300 : 0, y: 0 }, width: 100, height: 80 }),
  }),
}));

/** The cable the packet is on once it has started on the way from x to y */
function startedOn(links: string[]): string | null {
  const { unmount } = render(<PacketAnimation />);
  act(() => {
    useSimulationStore.getState().startSimulation(['x', 'y'], 'ping', links);
  });
  const on = useSimulationStore.getState().currentConnectionId;
  unmount();
  return on;
}

beforeEach(() => {
  usePresentationStore.getState().exit();
  usePresentationStore.getState().repairAll();
  useSimulationStore.getState().resetSimulation();
  useNetworkStore.setState({
    devices: [
      switchWith('x', [port(1), port(2)], { label: 'SW-X' }),
      switchWith('y', [port(1), port(2)], { label: 'SW-Y' }),
    ],
    // the cable drawn first is the one that is blocked (its ports come after those of the other)
    connections: [
      link('x', 'y', { id: 'blocked-one', sourcePort: 2, targetPort: 2 }),
      link('x', 'y', { id: 'open-one', sourcePort: 1, targetPort: 1 }),
    ],
  });
});

describe('PacketAnimation — between two cables, one of them blocked', () => {
  it('the drawing is as the test says', async () => {
    const { liveSpanningTree } = await import('@/utils/useSpanningTree');
    expect([...liveSpanningTree().blocked.keys()]).toEqual(['blocked-one']);
  });

  it('the packet takes the cable that forwards when the engine names none', () => {
    expect(startedOn([])).toBe('open-one');
  });

  it('and goes by the one the engine names', () => {
    expect(startedOn(['open-one'])).toBe('open-one');
  });

  it('it takes the first one when none is blocked', () => {
    useNetworkStore.setState({ connections: [link('x', 'y', { id: 'only', sourcePort: 2, targetPort: 2 })] });
    expect(startedOn([])).toBe('only');
  });
});
