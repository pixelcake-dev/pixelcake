/**
 * The blocked ports in the exported image: the mark of the canvas, at the
 * same place, in both themes, with the failures of the presentation as the
 * other marks have them, and nothing on a cable that is cut.
 */

import { describe, it, expect } from 'vitest';
import { ringCables, ringDevices } from '@/test/stpRing';
import { BLOCKED_MARK, blockedBarAt } from './blockedMark';
import {
  PALETTES,
  layoutDrawing,
  renderDrawingImage,
  type DrawingInput,
  type DrawingMarks,
  type ImageTheme,
  type TextMeasure,
} from './drawingImage';

const measure: TextMeasure = (text, font) => text.length * font.size * 0.5;

const marks = (failed: Partial<DrawingMarks> = {}): DrawingMarks => ({
  sourceId: null,
  targetId: null,
  failedDevices: [],
  failedConnections: [],
  route: null,
  ...failed,
});

const input = (overrides: Partial<DrawingInput> = {}): DrawingInput => ({
  devices: ringDevices(),
  connections: ringCables(),
  deviceTemplates: [],
  connectionTemplates: [],
  measureText: measure,
  ...overrides,
});

const cableOf = (scene: ReturnType<typeof layoutDrawing>, id: string) => {
  const cable = scene.cables.find(entry => entry.id === id);
  if (!cable) throw new Error(`no cable ${id}`);
  return cable;
};

/** The bars the picture draws: its `line` elements in the neutral colour of the theme */
function barsIn(svg: string, theme: ImageTheme): Element[] {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return [...doc.querySelectorAll('line')].filter(line => line.getAttribute('stroke') === PALETTES[theme].textLight);
}

describe('the blocked ports in the picture', () => {
  it('sit on the cable that is blocked, at its blocked end, where the canvas puts them', () => {
    const scene = layoutDrawing(input());
    expect(cableOf(scene, 'a').blocked).toEqual([]);
    expect(cableOf(scene, 'b').blocked).toEqual([]);
    const c = cableOf(scene, 'c');
    expect(c.blocked).toHaveLength(1);
    // the very bar the canvas draws on the very path
    expect(c.blocked[0]).toEqual(blockedBarAt(c.path, 'target'));
    expect(c.blocked[0].end).toBe('target');
  });

  it.each(['light', 'dark'] as const)('are drawn in the neutral colour of the %s theme, thin, with no corner', theme => {
    const { svg } = renderDrawingImage(input(), { theme });
    const bars = barsIn(svg, theme);
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute('stroke-width')).toBe(String(BLOCKED_MARK.width));
    expect(bars[0].getAttribute('stroke')).not.toBe('#ef4444');
    expect(bars[0].getAttribute('stroke-linecap')).toBeNull();
    // (and the other theme's colour is not on it)
    expect(barsIn(svg, theme === 'light' ? 'dark' : 'light')).toHaveLength(0);
  });

  it('go with the failures of the presentation: gone when one opens the port, back when it is repaired', () => {
    const atRest = (failed: Partial<DrawingMarks>) =>
      barsIn(renderDrawingImage(input({ marks: marks(failed) }), { theme: 'light' }).svg, 'light').length;
    expect(atRest({})).toBe(1);
    expect(atRest({ failedConnections: ['a'] })).toBe(0);
    expect(atRest({ failedDevices: ['sw1'] })).toBe(0);
    expect(atRest({ failedConnections: ['nothing'] })).toBe(1);
  });

  it('are not on a cable that is cut, which shows its own mark', () => {
    const scene = layoutDrawing(input({ marks: marks({ failedConnections: ['c'] }) }));
    const c = cableOf(scene, 'c');
    expect(c.blocked).toEqual([]);
    expect(c.cutMark).not.toBeNull();
  });

  it('are inside the picture', () => {
    const scene = layoutDrawing(input());
    const { x, y, width, height } = scene.bounds;
    for (const bar of cableOf(scene, 'c').blocked) {
      for (const [px, py] of [
        [bar.x1, bar.y1],
        [bar.x2, bar.y2],
      ]) {
        expect(px).toBeGreaterThanOrEqual(x - 0.001);
        expect(px).toBeLessThanOrEqual(x + width + 0.001);
        expect(py).toBeGreaterThanOrEqual(y - 0.001);
        expect(py).toBeLessThanOrEqual(y + height + 0.001);
      }
    }
  });

  it('are not in a drawing with no loop', () => {
    const scene = layoutDrawing(input({ connections: ringCables().slice(0, 2) }));
    expect(scene.cables.flatMap(cable => cable.blocked)).toEqual([]);
    const { svg } = renderDrawingImage(input({ connections: ringCables().slice(0, 2) }), { theme: 'light' });
    expect(barsIn(svg, 'light')).toHaveLength(0);
  });
});
