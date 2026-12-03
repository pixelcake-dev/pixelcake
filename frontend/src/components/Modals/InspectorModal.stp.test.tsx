/**
 * InspectorModal — the «Spanning tree» box of a switch: what the switch is
 * in the tree of the drawing as it is saved, its address, the sentence about
 * the modes, the warning of a storm; in both languages.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';
import { useUIStore } from '@/store/uiStore';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { setLanguage } from '@/i18n';
import { loadRing, ringCables, ringDevices, unboundCables } from '@/test/stpRing';
import { link, port, switchWith } from '@/test/networkFixtures';
import type { NetworkDevice } from '@/types';
import InspectorModal from './InspectorModal';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const store = () => useNetworkStore.getState();
const device = (label: string): NetworkDevice => {
  const found = store().devices.find(d => d.label === label);
  if (!found) throw new Error(`no device "${label}"`);
  return found;
};

function openInspector(label: string) {
  cleanup();
  useUIStore.getState().setInspectorDevice(device(label));
  useUIStore.getState().openModal('inspector');
  render(<InspectorModal />);
}

const box = () => screen.getByRole('group', { name: 'Spanning tree' });
const outputOf = (label: string) => within(box()).getByLabelText(label);

beforeEach(() => {
  usePresentationStore.getState().exit();
  usePresentationStore.getState().repairAll();
  loadRing();
  setLanguage('it');
});

afterEach(() => {
  cleanup();
  act(() => setLanguage('it'));
});

describe('InspectorModal — the spanning tree of a switch', () => {
  it('says that a switch is the root, and what its address is', () => {
    openInspector('SW-A');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Radice');
    expect(within(box()).queryByText('Verso la radice', { exact: false })).toBeNull();
    // (the name of the root is for the others)
    expect(within(box()).queryByLabelText('Radice')).toBeNull();
    expect(outputOf('Indirizzo MAC')).toHaveTextContent('02:00:00:00:00:01');
  });

  it('says its address in monospace, as it is said elsewhere, and does not let it be typed', () => {
    openInspector('SW-B');
    const mac = outputOf('Indirizzo MAC');
    expect(mac.querySelector('.font-mono')).toHaveTextContent('02:00:00:00:00:02');
    expect(within(box()).queryByRole('textbox', { name: 'Indirizzo MAC' })).toBeNull();
  });

  it('says which port goes towards the root, and who the root is', () => {
    openInspector('SW-B');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Verso la radice: porta 1');
    expect(outputOf('Radice')).toHaveTextContent('SW-A');

    // SW-C blocks its port 2 and goes to the root by port 1
    openInspector('SW-C');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Verso la radice: porta 1');
    expect(outputOf('Radice')).toHaveTextContent('SW-A');
  });

  it('says it in English too', () => {
    act(() => setLanguage('en'));
    cleanup();
    useUIStore.getState().setInspectorDevice(device('SW-B'));
    useUIStore.getState().openModal('inspector');
    render(<InspectorModal />);
    const english = within(screen.getByRole('group', { name: 'Spanning tree' }));
    expect(english.getByLabelText('Role in the drawing')).toHaveTextContent('Towards the root: port 1');
    expect(english.getByLabelText('Root')).toHaveTextContent('SW-A');
    expect(english.getByLabelText('MAC address')).toHaveTextContent('02:00:00:00:00:02');
    cleanup();
    useUIStore.getState().setInspectorDevice(device('SW-A'));
    render(<InspectorModal />);
    expect(screen.getByLabelText('Role in the drawing')).toHaveTextContent('Root');
  });

  it('names no port for a way to the root that is attached to none', () => {
    useNetworkStore.setState({ connections: unboundCables() });
    openInspector('SW-B');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent(/^Verso la radice$/);
  });

  it('the role is the one of the saved drawing, not of the form', () => {
    openInspector('SW-A');
    fireEvent.click(within(box()).getByLabelText('STP attivo'));
    expect(within(box()).getByLabelText('STP attivo')).not.toBeChecked();
    fireEvent.change(within(box()).getByLabelText('Priorità del bridge'), { target: { value: '61440' } });
    // nothing was saved: it is still the root
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Radice');
  });

  it('says that it takes no part when it is turned off, once saved', () => {
    store().updateDevice(device('SW-A').id, { stp: { enabled: false, mode: 'RSTP', priority: 32768 } });
    openInspector('SW-A');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Non partecipa: spanning tree spento.');
    // (and no tree has the others go to it: the ring is a storm, said below, but the next root is SW-B)
    openInspector('SW-C');
    expect(outputOf('Radice')).toHaveTextContent('SW-B');
  });

  it('says that a switch that has failed does not take part, in a presentation', () => {
    act(() => usePresentationStore.getState().enter());
    act(() => usePresentationStore.getState().toggleDeviceFailure('sw2'));
    openInspector('SW-B');
    expect(outputOf('Ruolo nel disegno')).toHaveTextContent('Non partecipa: il dispositivo è guasto.');
  });

  it('no longer says that spanning tree is not simulated', () => {
    openInspector('SW-A');
    expect(box()).not.toHaveTextContent(/simula|documentazione/);
    cleanup();
    act(() => setLanguage('en'));
    useUIStore.getState().setInspectorDevice(device('SW-A'));
    render(<InspectorModal />);
    expect(screen.getByRole('group', { name: 'Spanning tree' })).not.toHaveTextContent(/simulate|documentation/);
  });

  it('says, for the modes that have a tree for each VLAN, that there is one for all of them for now', () => {
    openInspector('SW-A');
    const mode = () => within(box()).getByLabelText('Modalità STP');
    const sentence = "Per ora la modalità non cambia il risultato: l'albero è uno solo per tutte le VLAN.";
    expect(box()).not.toHaveTextContent(sentence);
    fireEvent.change(mode(), { target: { value: 'PVST+' } });
    expect(box()).toHaveTextContent(sentence);
    fireEvent.change(mode(), { target: { value: 'MST' } });
    expect(box()).toHaveTextContent(sentence);
    fireEvent.change(mode(), { target: { value: 'STP' } });
    expect(box()).not.toHaveTextContent(sentence);

    cleanup();
    act(() => setLanguage('en'));
    useUIStore.getState().setInspectorDevice(device('SW-A'));
    render(<InspectorModal />);
    const english = () => screen.getByRole('group', { name: 'Spanning tree' });
    fireEvent.change(within(english()).getByLabelText('STP mode'), { target: { value: 'MST' } });
    expect(english()).toHaveTextContent('For now the mode does not change the result: there is one tree for all the VLANs.');
  });

  it('keeps the four columns of the box: the address on its own, the role and the root two each', () => {
    openInspector('SW-B');
    const cells = [...box().querySelectorAll('.grid > div')];
    expect(cells.map(cell => cell.className.match(/col-span-\d/)?.[0] ?? 'col-span-1')).toEqual([
      'col-span-1', // the box
      'col-span-1', // the mode
      'col-span-1', // the priority
      'col-span-1', // the address
      'col-span-2', // the role
      'col-span-2', // the root
    ]);
  });
});

describe('InspectorModal — a storm', () => {
  const allOff = () =>
    store().devices.forEach(d => store().updateDevice(d.id, { stp: { enabled: false, mode: 'RSTP', priority: 32768 } }));

  it('is said, in the style of the other warnings, on a switch of the loop', () => {
    allOff();
    openInspector('SW-A');
    const warning = box().querySelector('.modal-error-box');
    expect(warning).not.toBeNull();
    expect(warning).toHaveTextContent('Tempesta di broadcast: questo switch è in un anello senza spanning tree (SW-A, SW-B, SW-C)');
    expect(warning).toHaveTextContent('Accendi lo spanning tree');
  });

  it('is said in English', () => {
    allOff();
    act(() => setLanguage('en'));
    cleanup();
    useUIStore.getState().setInspectorDevice(device('SW-A'));
    render(<InspectorModal />);
    expect(screen.getByRole('group', { name: 'Spanning tree' }).querySelector('.modal-error-box')).toHaveTextContent(
      'Broadcast storm: this switch is in a loop without spanning tree (SW-A, SW-B, SW-C)'
    );
  });

  it('is said on a switch the storm reaches, too', () => {
    const tail = switchWith('sw4', [port(1)], { label: 'SW-D', mac: '02:00:00:00:00:04' });
    useNetworkStore.setState({
      devices: [...ringDevices(), tail],
      connections: [...ringCables(), link('sw1', 'sw4', { id: 'd', sourcePort: 3, targetPort: 1 })],
    });
    allOff();
    store().updateDevice('sw4', { stp: undefined });
    openInspector('SW-D');
    expect(box().querySelector('.modal-error-box')).toHaveTextContent('arriva fin qui da un anello senza spanning tree (SW-A, SW-B, SW-C)');
  });

  it('is not there when spanning tree breaks the loop', () => {
    openInspector('SW-A');
    expect(box().querySelector('.modal-error-box')).toBeNull();
  });
});
