/**
 * The mark of a blocked port on the cable, in both edge components: always
 * there, near the end that is blocked and named in the language of the app,
 * gone while a failure of the presentation opens the port, absent on a cable
 * that is cut, and no obstacle to a click on the cable.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { Position, ReactFlowProvider } from 'reactflow';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { useSimulationStore } from '@/store/simulationStore';
import { setLanguage } from '@/i18n';
import { loadRing, ringCables, unboundCables } from '@/test/stpRing';
import { MARK_COLORS } from '@/utils/drawingImage';
import { BLOCKED_MARK } from '@/utils/blockedMark';
import type { NetworkConnection } from '@/types';
import CustomEdge from './CustomEdge';
import ParticleEdge from './ParticleEdge';

const presentation = () => usePresentationStore.getState();
const cable = (id: string): NetworkConnection => {
  const found = ringCables().find(entry => entry.id === id);
  if (!found) throw new Error(`no cable ${id}`);
  return found;
};

type Kind = typeof CustomEdge | typeof ParticleEdge;

function Edge({ kind: Component, id, ...handlers }: { kind: Kind; id: string } & Record<string, unknown>) {
  const data = cable(id);
  return (
    <g {...handlers}>
      <Component
        id={id}
        source={data.source}
        target={data.target}
        sourceX={0}
        sourceY={0}
        targetX={300}
        targetY={0}
        sourcePosition={Position.Right}
        targetPosition={Position.Left}
        data={data}
      />
    </g>
  );
}

function renderEdge(kind: Kind, id: string, handlers: Record<string, unknown> = {}) {
  return render(
    <ReactFlowProvider>
      <svg>
        <Edge kind={kind} id={id} {...handlers} />
      </svg>
    </ReactFlowProvider>
  );
}

const marks = (container: HTMLElement) => [...container.querySelectorAll<SVGGElement>('g.edge-blocked-mark')];

beforeEach(() => {
  presentation().exit();
  presentation().repairAll();
  useSimulationStore.getState().resetSimulation();
  loadRing();
  setLanguage('it');
});

afterEach(() => act(() => setLanguage('it')));

describe.each([
  ['CustomEdge', CustomEdge],
  ['ParticleEdge', ParticleEdge],
] as const)('%s — a blocked port', (_name, kind) => {
  it('is marked, near the blocked end of the cable and nowhere else', () => {
    const { container } = renderEdge(kind, 'c');
    const [mark] = marks(container);
    expect(marks(container)).toHaveLength(1);
    // c is blocked at its target, which is at the right of this one
    expect(mark.dataset.end).toBe('target');
    const bar = [...mark.querySelectorAll('line')].at(-1)!;
    const x = Number(bar.getAttribute('x1'));
    expect(x).toBeGreaterThan(300 - BLOCKED_MARK.distance - 1);
    expect(x).toBeLessThan(300 - 10);
    expect(Number(bar.getAttribute('x2'))).toBeCloseTo(x, 5);
  });

  it('is not on a cable that forwards', () => {
    expect(marks(renderEdge(kind, 'a').container)).toHaveLength(0);
    expect(marks(renderEdge(kind, 'b').container)).toHaveLength(0);
  });

  it('is a thin neutral bar of the theme: not red, no corners, no glow', () => {
    const { container } = renderEdge(kind, 'c');
    const [bar] = [...marks(container)[0].querySelectorAll('line')].slice(-1);
    expect(bar.getAttribute('stroke')).toBe('var(--text-color-light)');
    expect(bar.getAttribute('stroke')).not.toBe(MARK_COLORS.failure);
    expect(bar.getAttribute('stroke-width')).toBe(String(BLOCKED_MARK.width));
    expect(bar.getAttribute('stroke-linecap')).toBe('butt');
    expect(marks(container)[0].innerHTML).not.toMatch(/filter|drop-shadow|rx=|<circle/);
  });

  it('says which port of which switch, in Italian and in English', () => {
    const { container } = renderEdge(kind, 'c');
    expect(marks(container)[0].querySelector('title')?.textContent).toBe(
      'Porta 2 di SW-C: bloccata dallo spanning tree'
    );
    act(() => setLanguage('en'));
    expect(marks(container)[0].querySelector('title')?.textContent).toBe('Port 2 of SW-C: blocked by spanning tree');
  });

  it('says it without a number for an end that is attached to no port', () => {
    useNetworkStore.setState({ connections: unboundCables() });
    const { container } = renderEdge(kind, 'c');
    expect(marks(container)[0].querySelector('title')?.textContent).toBe('Una porta di SW-C: bloccata dallo spanning tree');
    act(() => setLanguage('en'));
    expect(marks(container)[0].querySelector('title')?.textContent).toBe('A port of SW-C: blocked by spanning tree');
  });

  it('shows outside a presentation and in it, and goes while a failure opens the port', () => {
    const { container } = renderEdge(kind, 'c');
    expect(marks(container)).toHaveLength(1);

    act(() => presentation().enter());
    expect(marks(container)).toHaveLength(1);

    // the cable `a` is cut: the ring is open and nothing needs blocking
    act(() => presentation().toggleConnectionFailure('a'));
    expect(marks(container)).toHaveLength(0);

    act(() => presentation().toggleConnectionFailure('a'));
    expect(marks(container)).toHaveLength(1);

    // a device that fails does it too, and repairing it brings the mark back
    act(() => presentation().toggleDeviceFailure('sw1'));
    expect(marks(container)).toHaveLength(0);
    act(() => presentation().repairAll());
    expect(marks(container)).toHaveLength(1);
  });

  it('is not on a cable that is cut: it shows its own mark only', () => {
    act(() => presentation().enter());
    act(() => presentation().toggleConnectionFailure('c'));
    const { container } = renderEdge(kind, 'c');
    expect(marks(container)).toHaveLength(0);
    // (the cable itself is red and broken up)
    const path = container.querySelector<SVGPathElement>('path.react-flow__edge-path');
    expect([path?.style.stroke, path?.style.strokeDasharray]).toEqual([MARK_COLORS.failure, '3 7']);
  });

  it('moves with the cable and does not appear because another device moved', () => {
    const { container } = renderEdge(kind, 'c');
    const before = marks(container)[0].outerHTML;
    act(() => useNetworkStore.getState().updateDevice('sw1', { position: { x: 999, y: 999 } }));
    expect(marks(container)[0].outerHTML).toBe(before);
  });

  it('lets a click and a right click on it through to the cable', () => {
    const onClick = vi.fn();
    const onContextMenu = vi.fn();
    const { container } = renderEdge(kind, 'c', { onClick, onContextMenu });
    const bar = marks(container)[0].querySelector('line')!;
    // (what the pointer finds is wider than the bar, and takes the events)
    expect(bar.style.pointerEvents).toBe('stroke');
    fireEvent.click(bar);
    fireEvent.contextMenu(bar);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0][0].defaultPrevented).toBe(false);
  });
});

describe('ParticleEdge — nothing flows over a blocked cable', () => {
  it('draws the particles on a cable that forwards and none on one that is blocked', () => {
    const particles = (id: string) => renderEdge(ParticleEdge, id).container.querySelectorAll('.animated-particle').length;
    expect(particles('a')).toBeGreaterThan(0);
    expect(particles('c')).toBe(0);
  });
});
