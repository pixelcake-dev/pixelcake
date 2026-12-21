/**
 * The menu of a device and its window take the device as it is now, not as
 * it was the last time its drawing was made: what the drawing compares to
 * know whether to draw itself again (name, address, place) is not all a
 * device holds, and a change to the rest (made from the terminal, say)
 * leaves the drawing as it was. A window opened on what the drawing had
 * would show the old ports, and saving it would put them back.
 *
 * The canvas is the real one (React Flow included); only what jsdom lacks
 * is stubbed (test/measuredCanvas).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { ReactFlowProvider } from 'reactflow';
import { useNetworkStore } from '@/store/networkStore';
import { useUIStore } from '@/store/uiStore';
import { usePresentationStore } from '@/store/presentationStore';
import { createNewProject } from '@/utils/projectFileAccess';
import { stubMeasuringBrowser } from '@/test/measuredCanvas';
import NetworkCanvas from './NetworkCanvas';

const store = () => useNetworkStore.getState();

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function renderCanvas() {
  render(
    <ReactFlowProvider>
      <NetworkCanvas />
    </ReactFlowProvider>
  );
  await settle();
}

const deviceOf = (label: string) => screen.getByText(label).closest<HTMLElement>('.network-device')!;
const saved = (id: string) => store().devices.find((d) => d.id === id)!;

function addPc(label: string) {
  return store().addDevice({
    type: 'PC',
    label,
    ip: '192.168.1.10',
    subnet: '255.255.255.0',
    gateway: '192.168.1.1',
    position: { x: 0, y: 0 },
  });
}

beforeEach(() => {
  localStorage.clear();
  stubMeasuringBrowser();
  usePresentationStore.getState().exit();
  createNewProject({ name: 'Sede Milano' });
  useNetworkStore.setState({ selectedDeviceIds: [], clipboard: null });
  useUIStore.setState({ showWelcomeScreen: false, inspectorDevice: null });
  useUIStore.getState().closeContextMenu();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the menu and the window of a device take it as it is now', () => {
  it('the right button, after a change the drawing does not show: the menu has the change', async () => {
    const id = addPc('PC-1');
    await renderCanvas();

    act(() => store().updateDevice(id, { vendor: 'Acme', location: 'Piano 2' }));
    await settle();
    fireEvent.contextMenu(deviceOf('PC-1'), { clientX: 40, clientY: 50 });

    const device = useUIStore.getState().contextMenuDevice;
    expect(device?.vendor).toBe('Acme');
    expect(device?.location).toBe('Piano 2');
    // the device as saved, without what only the drawing needs
    expect(device).toEqual(saved(id));
  });

  it('a double click, after a change the drawing does not show: the window has the change', async () => {
    const id = addPc('PC-1');
    await renderCanvas();

    act(() => store().updateDevice(id, { vendor: 'Acme' }));
    await settle();
    fireEvent.doubleClick(deviceOf('PC-1'));

    expect(useUIStore.getState().modals.inspector).toBe(true);
    expect(useUIStore.getState().inspectorDevice?.vendor).toBe('Acme');
    expect(useUIStore.getState().inspectorDevice).toEqual(saved(id));
  });
});
