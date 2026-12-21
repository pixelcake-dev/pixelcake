/**
 * The packet and the ICMP error: a run that ends with an error going back to
 * the sender takes the stretches of the error after a stop where the packet
 * was dropped, and the store says where the error starts, so that the cables
 * draw it with the look of a failure.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { Position, ReactFlowProvider } from 'reactflow';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { link, port, switchWith } from '@/test/networkFixtures';
import CustomEdge from './CustomEdge';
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

  it('during the stop before the error, the packet of the flow does not run its last cable again', async () => {
    // a – b – c cabled; the packet a → b → c → b is dropped on b, the error starts on c (the router)
    // and goes back c → b → a. The stop on b has no cable: the error appears on c as a new packet
    const cables = [link('a', 'b', { id: 'ab' }), link('b', 'c', { id: 'bc' })];
    useNetworkStore.setState({ connections: cables });
    const x = { a: 0, b: 300, c: 600 };
    const started: { cable: string | null | undefined; hop: number; error: boolean; from: string | null }[] = [];
    const beginElement = vi.fn(function (this: SVGElement) {
      started.push({
        cable: this.closest('[data-cable]')?.getAttribute('data-cable'),
        hop: simulation().currentHop,
        error: this.parentElement?.getAttribute('data-error') === 'true',
        from: simulation().activeDeviceId,
      });
    });
    // (jsdom has no SMIL: the start of a packet on its cable is watched here)
    const original = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'beginElement');
    Object.defineProperty(SVGElement.prototype, 'beginElement', { value: beginElement, configurable: true });
    try {
      render(
        <ReactFlowProvider>
          <PacketAnimation />
          <svg>
            {cables.map((cable) => (
              <g key={cable.id} data-cable={cable.id}>
                <CustomEdge
                  id={cable.id}
                  source={cable.source}
                  target={cable.target}
                  sourceX={x[cable.source as 'a' | 'b'] + 100}
                  sourceY={40}
                  targetX={x[cable.target as 'b' | 'c']}
                  targetY={40}
                  sourcePosition={Position.Right}
                  targetPosition={Position.Left}
                  data={cable}
                />
              </g>
            ))}
          </svg>
        </ReactFlowProvider>
      );
      act(() => {
        simulation().startSimulation(['a', 'b', 'c', 'b', 'c', 'b', 'a'], 'ping', ['ab', 'bc', 'bc', '', 'bc', 'ab'], null, 4);
      });
      // what is on the board, a moment at a time, while the packet stops on b before the error
      const duringTheStop: (string | null)[] = [];
      for (let ms = 0; ms < 20_000 && simulation().isRunning; ms += 10) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });
        if (simulation().isRunning && simulation().currentHop === 3) {
          duringTheStop.push(simulation().currentConnectionId);
        }
      }
      expect(duringTheStop.length).toBeGreaterThan(0);
      expect(new Set(duringTheStop)).toEqual(new Set([null]));
      // no packet starts on b – c at the stop; the red one leaves c at the next hop
      expect(started.map(({ cable, hop }) => `${cable}@${hop}`)).toEqual(['ab@0', 'bc@1', 'bc@2', 'bc@4', 'ab@5']);
      expect(started.find(({ hop }) => hop === 4)).toEqual({ cable: 'bc', hop: 4, error: true, from: 'c' });
      expect(started.filter(({ hop }) => hop < 4).every(({ error }) => !error)).toBe(true);
    } finally {
      if (original) Object.defineProperty(SVGElement.prototype, 'beginElement', original);
      else delete (SVGElement.prototype as { beginElement?: unknown }).beginElement;
    }
  });

  it('a run with no error has none marked', () => {
    render(<PacketAnimation />);
    act(() => {
      simulation().startSimulation(['a', 'b'], 'ping', ['ab']);
    });
    expect(simulation().icmpFrom).toBeNull();
  });
});
