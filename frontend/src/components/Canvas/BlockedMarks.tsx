/**
 * The mark of a blocked port, on a cable: a thin bar across it, near the end
 * that is blocked, in the neutral colour of the theme (red is for failures,
 * the accent for what is chosen). It is part of the cable: a click or a right
 * click on it is a click on the cable, which is what the events do, as they
 * go up to it. The picture of the drawing draws the same bar at the same
 * place (utils/blockedMark.ts).
 */

import { useT } from '@/i18n';
import { BLOCKED_MARK, blockedBars } from '@/utils/blockedMark';
import type { BlockedEnd } from '@/utils/useSpanningTree';

interface Props {
  /** The path of the cable, from its source to its target */
  path: string;
  blocked: BlockedEnd[];
}

const BlockedMarks = ({ path, blocked }: Props) => {
  const t = useT();
  return (
    <>
      {blockedBars(
        path,
        blocked.map(entry => entry.end)
      ).map(bar => {
        const named = blocked.find(entry => entry.end === bar.end);
        const points = { x1: bar.x1, y1: bar.y1, x2: bar.x2, y2: bar.y2 };
        return (
          <g key={bar.end} className="edge-blocked-mark" data-end={bar.end}>
            {named && <title>{t.canvas.cable.blocked(named.device, named.port)}</title>}
            {/* what the pointer finds: wider than the bar, which is a line */}
            <line
              {...points}
              stroke="transparent"
              strokeWidth={BLOCKED_MARK.hit}
              style={{ pointerEvents: 'stroke' }}
            />
            <line
              {...points}
              stroke="var(--text-color-light)"
              strokeWidth={BLOCKED_MARK.width}
              strokeLinecap="butt"
              style={{ pointerEvents: 'none' }}
            />
          </g>
        );
      })}
    </>
  );
};

export default BlockedMarks;
