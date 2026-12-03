/**
 * ConnectionInspectorModal — what spanning tree does with the ports at the
 * ends of a cable, read only: for each end on a switch that takes part, its
 * state and its role; nothing for the others.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, within, cleanup, act } from '@testing-library/react';
import { useUIStore } from '@/store/uiStore';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { setLanguage } from '@/i18n';
import { loadRing, ringCables, ringDevices } from '@/test/stpRing';
import { device, link, nic } from '@/test/networkFixtures';
import type { NetworkConnection } from '@/types';
import ConnectionInspectorModal from './ConnectionInspectorModal';

function open(connection: NetworkConnection) {
  cleanup();
  useUIStore.getState().setInspectorConnection(connection);
  useUIStore.getState().openModal('connectionInspector');
  render(<ConnectionInspectorModal />);
}

const cableOf = (id: string): NetworkConnection => ringCables().find(entry => entry.id === id)!;
const box = () => screen.queryByRole('group', { name: 'Spanning tree' });
const line = (label: string) => within(box()!).getByLabelText(label);

beforeEach(() => {
  usePresentationStore.getState().exit();
  usePresentationStore.getState().repairAll();
  loadRing();
  act(() => setLanguage('it'));
});

afterEach(() => {
  cleanup();
  act(() => setLanguage('it'));
});

describe('ConnectionInspectorModal — spanning tree', () => {
  it('says, for each end on a switch, whether it forwards or is blocked, and its role in words', () => {
    open(cableOf('c'));
    expect(line('Porta 2 di SW-B')).toHaveTextContent('Inoltra: porta designata');
    expect(line('Porta 2 di SW-C')).toHaveTextContent('Bloccata: porta alternativa, un altro switch porta questo cavo');
  });

  it('says the way to the root', () => {
    open(cableOf('a'));
    expect(line('Porta 1 di SW-A')).toHaveTextContent('Inoltra: porta designata');
    expect(line('Porta 1 di SW-B')).toHaveTextContent('Inoltra: porta verso la radice');
  });

  it('says it in English', () => {
    act(() => setLanguage('en'));
    open(cableOf('c'));
    const english = within(screen.getByRole('group', { name: 'Spanning tree' }));
    expect(english.getByLabelText('Port 2 of SW-B')).toHaveTextContent('Forwarding: designated port');
    expect(english.getByLabelText('Port 2 of SW-C')).toHaveTextContent('Blocked: alternate port, another switch carries this cable');
  });

  it('says a backup port when another port of the same switch carries the cable', () => {
    useNetworkStore.setState({
      devices: ringDevices().slice(0, 2),
      connections: [
        { id: 'x', source: 'sw1', target: 'sw2', sourcePort: 1, targetPort: 1 },
        { id: 'y', source: 'sw1', target: 'sw2', sourcePort: 2, targetPort: 2 },
      ],
    });
    open(useNetworkStore.getState().connections[1]);
    expect(line('Porta 2 di SW-B')).toHaveTextContent('Bloccata: porta alternativa');
    expect(line('Porta 2 di SW-A')).toHaveTextContent('Inoltra: porta designata');
  });

  it('shows only the end on a switch for a cable to an end device', () => {
    const pc = device({ id: 'pc', label: 'PC-1', ip: '10.0.0.5', nics: [nic()] });
    const plug = link('pc', 'sw1', { id: 'p', sourceNic: 'nic-1', targetPort: 5 });
    useNetworkStore.setState({ devices: [...ringDevices(), pc], connections: [...ringCables(), plug] });
    open(plug);
    const all = within(box()!).getAllByRole('status');
    expect(all).toHaveLength(1);
    expect(line('Porta 5 di SW-A')).toHaveTextContent('Inoltra: porta designata');
  });

  it('shows nothing when the cable touches no switch that takes part', () => {
    const [one, two] = [
      device({ id: 'pc1', label: 'PC-1', nics: [nic()] }),
      device({ id: 'pc2', label: 'PC-2', nics: [nic()] }),
    ];
    useNetworkStore.setState({ devices: [one, two], connections: [link('pc1', 'pc2', { id: 'z' })] });
    open(useNetworkStore.getState().connections[0]);
    expect(box()).toBeNull();
  });

  it('shows nothing for a switch where spanning tree is off', () => {
    useNetworkStore.setState({
      devices: ringDevices().map(d => (d.id === 'sw2' ? { ...d, stp: { enabled: false } } : d)),
    });
    open(cableOf('a'));
    // (the end on SW-A still takes part; the one on SW-B does not)
    expect(within(box()!).getAllByRole('status')).toHaveLength(1);
    expect(within(box()!).queryByLabelText('Porta 1 di SW-B')).toBeNull();
    open(cableOf('c'));
    expect(within(box()!).getAllByRole('status')).toHaveLength(1);
    expect(within(box()!).queryByLabelText('Porta 2 di SW-B')).toBeNull();
    expect(line('Porta 2 di SW-C')).toHaveTextContent('Inoltra');
  });

  it('follows a failure of the presentation: the blocked port opens', () => {
    act(() => usePresentationStore.getState().enter());
    act(() => usePresentationStore.getState().toggleConnectionFailure('a'));
    open(cableOf('c'));
    expect(line('Porta 2 di SW-C')).toHaveTextContent('Inoltra');
  });
});
