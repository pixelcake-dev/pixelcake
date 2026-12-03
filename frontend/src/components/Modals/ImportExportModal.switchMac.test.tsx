/**
 * Importing a YAML file in the drawing that is there (append) and in place of
 * it: the switches that come in keep their address when the board does not
 * have it, and take another when it does; none is left without one.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { answerConfirms } from '@/test/confirm';
import { useNetworkStore } from '@/store/networkStore';
import { useUIStore } from '@/store/uiStore';
import { createNewProject } from '@/utils/projectFileAccess';
import { macDigits, isMac } from '@/utils/switchMac';
import ImportExportModal from './ImportExportModal';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const FILE = (mac: string) =>
  [
    'pixelcake:',
    '  devices:',
    '    - name: SW-A',
    '      type: Switch',
    '      template_id: tpl-switch',
    `      mac: "${mac}"`,
    '      stp:',
    '        enabled: false',
    '        mode: RSTP',
    '        priority: 4096',
    '    - name: SW-B',
    '      type: Switch',
    '      template_id: tpl-switch',
  ].join('\n');

const devices = () => useNetworkStore.getState().devices;

async function chooseFile(text: string) {
  render(<ImportExportModal />);
  fireEvent.click(screen.getByRole('button', { name: /Import$/ }));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file input');
  fireEvent.change(input, { target: { files: [new File([text], 'rete.yaml', { type: 'text/yaml' })] } });
  await screen.findByText('Dispositivi trovati');
}

describe('ImportExportModal — the address of an imported switch', () => {
  beforeEach(() => {
    localStorage.clear();
    createNewProject({ name: 'Sede Milano' });
    useNetworkStore.getState().addDevice({
      type: 'Switch',
      label: 'SW-1',
      ip: '10.0.0.2',
      subnet: '255.255.255.0',
      gateway: '',
      position: { x: 0, y: 0 },
      portCount: 2,
      ports: [{ id: 1, enabled: true }, { id: 2, enabled: true }],
    });
    useUIStore.setState(state => ({ modals: { ...state.modals, importExport: true } }));
    vi.clearAllMocks();
  });

  it('adding keeps an address the board does not have', async () => {
    await chooseFile(FILE('02:00:00:00:00:77'));
    fireEvent.click(screen.getByLabelText('Aggiungi alla topologia'));
    fireEvent.click(screen.getByRole('button', { name: 'Importa' }));

    expect(devices().find(d => d.label === 'SW-A')?.mac).toBe('02:00:00:00:00:77');
    // (and its spanning tree off, with the priority it keeps)
    expect(devices().find(d => d.label === 'SW-A')?.stp).toEqual({ enabled: false, mode: 'RSTP', priority: 4096 });
  });

  it('adding never gives a switch an address the board already has, and gives one to the switch that came with none', async () => {
    const taken = devices()[0].mac;
    expect(isMac(taken)).toBe(true);
    await chooseFile(FILE(taken ?? ''));
    fireEvent.click(screen.getByLabelText('Aggiungi alla topologia'));
    fireEvent.click(screen.getByRole('button', { name: 'Importa' }));

    const digits = devices().map(d => macDigits(d.mac));
    expect(devices().map(d => d.label)).toEqual(['SW-1', 'SW-A', 'SW-B']);
    expect(digits.every(Boolean)).toBe(true);
    expect(new Set(digits).size).toBe(3);
  });

  it('replacing the drawing gives the switches of the file the addresses of the series', async () => {
    answerConfirms(true);
    await chooseFile(FILE('02:00:00:00:00:77'));
    fireEvent.click(screen.getByRole('button', { name: 'Importa' }));

    await waitFor(() => expect(devices().map(d => d.label)).toEqual(['SW-A', 'SW-B']));
    expect(devices().map(d => d.mac)).toEqual(['02:00:00:00:00:77', '02:00:00:00:00:01']);
  });
});
