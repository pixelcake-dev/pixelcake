/**
 * A window open over the board, or a question: while one is, the keys are
 * its own. The terminal floats beside the board and is not one of them: it
 * gives the keyboard up too, so that a command typed behind a window cannot
 * change what that window is about to save.
 */

import { useUIStore } from '@/store/uiStore';
import { useConfirmStore } from '@/store/confirmStore';

type Windows = ReturnType<typeof useUIStore.getState>['modals'];

function anyWindowOpen(modals: Windows): boolean {
  return Object.entries(modals).some(([name, open]) => name !== 'codeTerminal' && open);
}

/** True while a window is open over the board, the question included */
export function windowOverBoard(): boolean {
  return Boolean(useConfirmStore.getState().pending) || anyWindowOpen(useUIStore.getState().modals);
}

/** The same, for a component that is drawn again when it changes */
export function useWindowOverBoard(): boolean {
  const asking = useConfirmStore((state) => Boolean(state.pending));
  const open = useUIStore((state) => anyWindowOpen(state.modals));
  return asking || open;
}
