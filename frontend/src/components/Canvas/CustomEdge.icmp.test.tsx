/**
 * CustomEdge — the packet of an ICMP error going back to the sender has the
 * colour of a failure; the packet of the flow itself keeps the colour of its kind.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { Position, ReactFlowProvider } from 'reactflow';
import { useSimulationStore } from '@/store/simulationStore';
import type { NetworkConnection } from '@/types';
import { FLOW_MODEL_COLORS } from '@/types/network';
import CustomEdge from './CustomEdge';

const CABLE: NetworkConnection = { id: 'cable-1', source: 'dev-a', target: 'dev-b' };
const FAILURE = '#ef4444';

function packetColour(): string | null | undefined {
  const { container } = render(
    <ReactFlowProvider>
      <svg>
        <CustomEdge
          id="cable-1"
          source="dev-a"
          target="dev-b"
          sourceX={0}
          sourceY={0}
          targetX={300}
          targetY={0}
          sourcePosition={Position.Right}
          targetPosition={Position.Left}
          data={CABLE}
        />
      </svg>
    </ReactFlowProvider>
  );
  return container.querySelector('circle')?.getAttribute('fill');
}

beforeEach(() => {
  useSimulationStore.getState().resetSimulation();
});

describe('CustomEdge — the packet and the error', () => {
  it('the packet of the flow has the colour of its kind', () => {
    // a → b dropped, then the error goes b → a
    useSimulationStore.getState().startSimulation(['dev-a', 'dev-b', 'dev-a'], 'ping', [], null, 1);
    useSimulationStore.getState().setCurrentHop(0);
    useSimulationStore.getState().setCurrentConnection('cable-1', false, 500);
    expect(packetColour()).toBe(FLOW_MODEL_COLORS.ping);
  });

  it('the packet of the error, coming back on the same cable, has the colour of a failure', () => {
    useSimulationStore.getState().startSimulation(['dev-a', 'dev-b', 'dev-a'], 'ping', [], null, 1);
    useSimulationStore.getState().setCurrentHop(1);
    useSimulationStore.getState().setCurrentConnection('cable-1', true, 500);
    expect(packetColour()).toBe(FAILURE);
  });

  it('a run with no error never has a red packet', () => {
    useSimulationStore.getState().startSimulation(['dev-a', 'dev-b', 'dev-a'], 'web');
    useSimulationStore.getState().setCurrentHop(1);
    useSimulationStore.getState().setCurrentConnection('cable-1', true, 500);
    expect(packetColour()).toBe(FLOW_MODEL_COLORS.web);
  });
});
