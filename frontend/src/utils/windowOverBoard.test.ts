/**
 * What counts as a window over the board: any window, and a question; the
 * terminal floats beside the board and does not.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUIStore } from '@/store/uiStore';
import { useConfirmStore } from '@/store/confirmStore';
import { useWindowOverBoard, windowOverBoard } from './windowOverBoard';

const setWindows = (windows: Partial<ReturnType<typeof useUIStore.getState>['modals']>) =>
  useUIStore.setState((state) => ({ modals: { ...state.modals, ...windows } }));

afterEach(() => {
  act(() => {
    setWindows({ inspector: false, help: false, codeTerminal: false });
    useConfirmStore.setState({ pending: null });
  });
});

describe('a window over the board', () => {
  it('none: nothing open, or the terminal alone', () => {
    expect(windowOverBoard()).toBe(false);
    setWindows({ codeTerminal: true });
    expect(windowOverBoard()).toBe(false);
  });

  it('any window, with the terminal open or not', () => {
    setWindows({ inspector: true });
    expect(windowOverBoard()).toBe(true);
    setWindows({ inspector: false, help: true, codeTerminal: true });
    expect(windowOverBoard()).toBe(true);
  });

  it('a question', () => {
    useConfirmStore.setState({ pending: { title: 'Eliminare PC-1?' } as never });
    expect(windowOverBoard()).toBe(true);
  });

  it('the hook follows it', () => {
    const { result } = renderHook(() => useWindowOverBoard());
    expect(result.current).toBe(false);
    act(() => setWindows({ codeTerminal: true }));
    expect(result.current).toBe(false);
    act(() => setWindows({ inspector: true }));
    expect(result.current).toBe(true);
    act(() => setWindows({ inspector: false }));
    expect(result.current).toBe(false);
    act(() => useConfirmStore.setState({ pending: { title: 'Eliminare PC-1?' } as never }));
    expect(result.current).toBe(true);
  });
});
