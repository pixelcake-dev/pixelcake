/**
 * The keys of annotation mode («Modalità appunti»): A turns it on and off,
 * while building and while presenting; Esc turns it off. Not while a field
 * is typed in, not while a window is open over the board (the terminal
 * floats beside it and is not one), not with Ctrl, Cmd, Alt or Shift.
 *
 * A press of Esc that leaves the mode is marked as used: the presentation
 * is left only at the next one.
 */

import { useEffect } from 'react';
import { useMarkerStore } from '@/store/markerStore';
import { plainLetter } from '@/utils/shortcutKey';
import { windowOverBoard } from '@/utils/windowOverBoard';

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export function useMarkerKeys(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (isTyping(event.target) || windowOverBoard()) return;
      const marker = useMarkerStore.getState();
      if (event.key === 'Escape') {
        if (!marker.active) return;
        event.preventDefault();
        marker.setActive(false);
        return;
      }
      if (plainLetter(event) === 'a') {
        event.preventDefault();
        marker.toggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
