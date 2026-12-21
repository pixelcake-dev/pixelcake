/**
 * The packet and the ICMP error: a run that ends with an error going back to
 * the sender takes the stretches of the error after a stop where the packet
 * was dropped, and the store says where the error starts, so that the cables
 * draw it with the look of a failure.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { link, port, switchWith } from '@/test/networkFixtures';
import PacketAnimation from './PacketAnimation';

vi.mock('reactflow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('reactflow')>()),
  useReactFlow: () => ({
    getNode: (id: string) => ({
      id,
      position: { x: { a: 0, b: 300, c: 600, d: 900 }[id] ?? 0, y: 0 },
      width: 100,
      height: 80,
    }),
  }),
}));

const simulation = () => useSimulationStore.getState();

beforeEach(() => {
  vi.useFakeTimers();
  usePresentationStore.getState().exit();
  simulation().resetSimulation();
  useNetworkStore.setState({
    devices: ['a', 'b', 'c', 'd'].map((id) => switchWith(id, [port(1), port(2)], { label: id })),
    // a–b and c–d are cabled; nothing joins b to c
    connections: [link('a', 'b', { id: 'ab' }), link('c', 'd', { id: 'cd' })],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Watches the cables the packet travels on, in order, with the hop of the store when it entered each */
function watchCables() {
  const seen: { cable: string; hop: number; error: boolean }[] = [];
  const unsubscribe = useSimulationStore.subscribe((state, before) => {
    if (state.currentConnectionId && state.currentConnectionId !== before.currentConnectionId) {
      seen.push({
        cable: state.currentConnectionId,
        hop: state.currentHop,
        error: state.icmpFrom !== null && state.currentHop >= state.icmpFrom,
      });
    }
  });
  return { seen, unsubscribe };
}

/** Lets the run go to its end */
async function untilTheEnd() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
}

describe('PacketAnimation — the error going back', () => {
  it('travels the stretches of the error after the flow, and marks them as the error from the router on', async () => {
    render(<PacketAnimation />);
    const { seen, unsubscribe } = watchCables();
    // the packet a → b is dropped; the error starts on c and goes to d (b and c are not cabled together)
    act(() => {
      simulation().startSimulation(['a', 'b', 'c', 'd'], 'ping', ['ab', '', 'cd'], null, 2);
    });
    expect(simulation().icmpFrom).toBe(2);
    await untilTheEnd();
    unsubscribe();
    expect(seen).toEqual([
      { cable: 'ab', hop: 0, error: false },
      { cable: 'cd', hop: 2, error: true },
    ]);
  });

  it('stops on the device where the packet was dropped before the error appears', async () => {
    render(<PacketAnimation />);
    act(() => {
      simulation().startSimulation(['a', 'b', 'c', 'd'], 'ping', ['ab', '', 'cd'], null, 2);
    });
    // the packet has crossed a–b and waits on b: the next hop is the one with no cable
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(simulation().currentHop).toBe(1);
    expect(simulation().activeDeviceId).toBe('b');
    expect(simulation().isRunning).toBe(true);
  });

  it('leaves the answer where the packet was dropped, and forgets the error when the run is over', async () => {
    render(<PacketAnimation />);
    act(() => {
      simulation().startSimulation(['a', 'b', 'c', 'd'], 'ping', ['ab', '', 'cd'], { arrives: false, deviceId: 'b' }, 2);
    });
    await untilTheEnd();
    expect(simulation().isRunning).toBe(false);
    expect(simulation().icmpFrom).toBeNull();
    expect(simulation().answer).toEqual({ arrives: false, deviceId: 'b' });
  });

  it('a run with no error has none marked', () => {
    render(<PacketAnimation />);
    act(() => {
      simulation().startSimulation(['a', 'b'], 'ping', ['ab']);
    });
    expect(simulation().icmpFrom).toBeNull();
  });
});
