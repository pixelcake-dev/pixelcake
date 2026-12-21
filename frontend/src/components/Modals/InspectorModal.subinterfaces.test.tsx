/**
 * InspectorModal tests — the sub-interfaces of a router port (a router on a
 * stick) and the native VLAN of a switch trunk, on the network of the
 * documentation (documentation/fixtures/building-router-on-a-stick): the
 * window of R-1 shows them in the ports overview, the «Porte», «DHCP» and
 * «NAT» tabs, refuses what cannot work, and saves what the engine then reads.
 * Runs against the real stores.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { toast } from 'sonner';
import { useUIStore } from '@/store/uiStore';
import { useNetworkStore } from '@/store/networkStore';
import { parseProjectFile } from '@/utils/projectFile';
import { listInterfaces, resolveDhcp } from '@/engine';
import type { NetworkDevice } from '@/types';
import fixtureText from '../../../../documentation/fixtures/building-router-on-a-stick.pixelcake.json?raw';
import InspectorModal from './InspectorModal';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const store = () => useNetworkStore.getState();

function device(label: string): NetworkDevice {
  const found = store().devices.find((d) => d.label === label);
  if (!found) throw new Error(`no device "${label}"`);
  return found;
}

function openInspector(label: string) {
  cleanup();
  useUIStore.getState().setInspectorDevice(device(label));
  useUIStore.getState().openModal('inspector');
  render(<InspectorModal />);
}

const openTab = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const saveDevice = () => fireEvent.click(screen.getByRole('button', { name: 'Salva' }));
const selectPort = (id: number) => fireEvent.click(screen.getByText(String(id), { selector: '.port-number' }));
const sub = (name: string) => within(screen.getByRole('group', { name }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(toast.error).mockClear();
  store().clearAllDevices();
  const parsed = parseProjectFile(fixtureText);
  if (!parsed.ok) throw new Error('the fixture does not open');
  const [canvas] = parsed.project.canvases;
  store().loadTopology(canvas.devices, canvas.connections);
  useUIStore.getState().closeModal('inspector');
});

describe('InspectorModal — the first screen of a router with sub-interfaces', () => {
  it('lists each sub-interface under its port, with its address and what it does', () => {
    openInspector('R-1');
    const first = screen.getByTestId('overview-sub-1.10');
    expect(first).toHaveTextContent('Porta 1.10');
    expect(first).toHaveTextContent('192.168.10.1/24');
    expect(first).toHaveTextContent('server DHCP');
    expect(screen.getByTestId('overview-sub-1.20')).toHaveTextContent('192.168.20.1/24');
    expect(screen.getByTestId('overview-sub-1.30')).toHaveTextContent('192.168.30.1/24');
    // the port itself says it has three
    expect(screen.getByText(/3 sottointerfacce/)).toBeInTheDocument();
  });
});

describe('InspectorModal — «Porte»', () => {
  it('shows the port as a trunk, with its three sub-interfaces open under the address of the port', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    const grid = within(document.querySelector('.port-grid') as HTMLElement);
    expect(grid.getAllByRole('button')[0]).toHaveClass('port-box-trunk');
    selectPort(1);
    expect(screen.getByLabelText('Indirizzo IP', { selector: '#port-ip' })).toHaveValue('192.168.1.1');
    expect(screen.getByRole('group', { name: 'Porta 1.10' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Porta 1.20' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Porta 1.30' })).toBeInTheDocument();
    expect(sub('Porta 1.10').getByLabelText('Indirizzo IP')).toHaveValue('192.168.10.1');
    expect(sub('Porta 1.10').getByLabelText('Server DHCP attivo')).toBeChecked();
    expect(sub('Porta 1.10').getByLabelText('Primo indirizzo')).toHaveValue('192.168.10.100');
    // what the pool gave out is said under it, as under the pool of a port
    expect(sub('Porta 1.10').getByText(/Gateway consegnato 192\.168\.10\.1 · 2 assegnati, 98 liberi su 100/)).toBeInTheDocument();
    // port 2 has none
    selectPort(2);
    expect(screen.queryByRole('group', { name: 'Porta 1.10' })).not.toBeInTheDocument();
    expect(screen.getByText(/Nessuna sottointerfaccia/)).toBeInTheDocument();
  });

  it('adds one, saves it with the device, and the engine reads it as one more interface', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi una sottointerfaccia' }));
    // (10, 20 and 30 are taken)
    const added = sub('Porta 1.40');
    fireEvent.change(added.getByLabelText('Indirizzo IP'), { target: { value: '192.168.40.1' } });
    // nothing reaches the drawing before the device is saved
    expect(device('R-1').ports?.[0].subinterfaces).toHaveLength(3);
    saveDevice();
    expect(toast.error).not.toHaveBeenCalled();
    const kept = device('R-1').ports?.[0].subinterfaces;
    expect(kept?.map((one) => one.vlan)).toEqual([10, 20, 30, 40]);
    expect(kept?.[3]).toEqual({ vlan: 40, ip: '192.168.40.1', subnet: '255.255.255.0' });
    expect(listInterfaces(device('R-1')).map((iface) => iface.key)).toContain('port:1.40');
  });

  it('removes one with its pool', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.10' }));
    saveDevice();
    expect(device('R-1').ports?.[0].subinterfaces?.map((one) => one.vlan)).toEqual([20, 30]);
    expect(resolveDhcp({ devices: store().devices, connections: store().connections }).pools).toHaveLength(0);
  });

  it('does not save a sub-interface whose address is not one, and says which', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.change(sub('Porta 1.20').getByLabelText('Indirizzo IP'), { target: { value: 'venti' } });
    saveDevice();
    expect(toast.error).toHaveBeenCalledWith('Porta 1.20: "venti" non è un indirizzo IPv4 valido');
    expect(device('R-1').ports?.[0].subinterfaces?.[1].ip).toBe('192.168.20.1');
  });

  it('does not save two sub-interfaces on one network, and says so under the field', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.change(sub('Porta 1.20').getByLabelText('Indirizzo IP'), { target: { value: '192.168.30.7' } });
    expect(sub('Porta 1.20').getByText(/192\.168\.30\.0\/24 si sovrappone a porta 1\.30/)).toBeInTheDocument();
    saveDevice();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Porta 1.20: 192.168.30.0/24'));
    expect(device('R-1').ports?.[0].subinterfaces?.[1].ip).toBe('192.168.20.1');
  });

  it('does not save a VLAN twice on a port', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.change(
      within(screen.getByTestId('subinterface-2')).getByLabelText('Numero VLAN'),
      { target: { value: '10' } }
    );
    saveDevice();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('La VLAN 10 ha già una sottointerfaccia'));
  });

  it('does not save a sub-interface whose VLAN is no number, and says which one by its place', () => {
    openInspector('R-1');
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.change(
      within(screen.getByTestId('subinterface-1')).getByLabelText('Numero VLAN'),
      { target: { value: 'abc' } }
    );
    saveDevice();
    expect(toast.error).toHaveBeenCalledWith(
      'Porta 1, sottointerfaccia 2: Manca il numero della VLAN: scrivi un numero da 1 a 4094'
    );
    expect(device('R-1').ports?.[0].subinterfaces?.map((one) => one.vlan)).toEqual([10, 20, 30]);
  });
});

describe('InspectorModal — «DHCP»', () => {
  it('lists the pool of a sub-interface under its name, and edits it', () => {
    openInspector('R-1');
    openTab(/^DHCP/);
    const ranges = within(screen.getByRole('region', { name: 'Intervalli di indirizzi' }));
    expect(ranges.getByText(/Porta 1\.10 \(192\.168\.10\.1\)/)).toBeInTheDocument();
    expect(ranges.getByLabelText('Server DHCP sulla porta 1.10')).toBeChecked();
    // the other sub-interfaces have an address and no pool yet
    expect(ranges.getByLabelText('Server DHCP sulla porta 1.20')).not.toBeChecked();

    fireEvent.change(ranges.getByLabelText('Ultimo indirizzo, porta 1.10'), { target: { value: '192.168.10.150' } });
    // the tick on another one asks for the range of its network
    fireEvent.click(ranges.getByLabelText('Server DHCP sulla porta 1.20'));
    expect(ranges.getByLabelText('Primo indirizzo, porta 1.20')).toHaveValue('192.168.20.100');
    saveDevice();
    const subs = device('R-1').ports?.[0].subinterfaces;
    expect(subs?.[0].dhcpServer).toMatchObject({ start: '192.168.10.100', end: '192.168.10.150' });
    expect(subs?.[1].dhcpServer).toEqual({ start: '192.168.20.100', end: '192.168.20.199' });
    const dhcp = resolveDhcp({ devices: store().devices, connections: store().connections });
    expect(dhcp.pools.map((pool) => pool.interfaceKey).sort()).toEqual(['port:1.10', 'port:1.20']);
  });

  it('switches a pool of a sub-interface off', () => {
    openInspector('R-1');
    openTab(/^DHCP/);
    fireEvent.click(screen.getByLabelText('Server DHCP sulla porta 1.10'));
    saveDevice();
    expect(device('R-1').ports?.[0].subinterfaces?.[0].dhcpServer).toBeUndefined();
  });

  it('says the range of a sub-interface cannot work in its own words', () => {
    openInspector('R-1');
    openTab(/^DHCP/);
    fireEvent.change(screen.getByLabelText('Primo indirizzo, porta 1.10'), { target: { value: '10.0.0.1' } });
    expect(
      screen.getAllByRole('alert').map((alert) => alert.textContent).join(' ')
    ).toContain('è fuori dalla rete della porta 1.10 (192.168.10.0/24)');
  });
});

describe('InspectorModal — «NAT»', () => {
  it('lists the sub-interfaces that have an address, and ticks NAT on one of them', () => {
    openInspector('R-1');
    openTab(/^NAT/);
    const ports = within(screen.getByRole('region', { name: 'Porte con NAT' }));
    expect(ports.getByLabelText('NAT sulla porta 2')).toBeChecked();
    expect(ports.getByLabelText('NAT sulla porta 1.10')).not.toBeChecked();
    fireEvent.click(ports.getByLabelText('NAT sulla porta 1.10'));
    saveDevice();
    expect(device('R-1').ports?.[0].subinterfaces?.[0].nat).toBe(true);
    expect(device('R-1').ports?.[1].nat).toBe(true);
  });

  it('publishes the address of a sub-interface: the picker offers it as «Porta 1.30»', () => {
    openInspector('R-1');
    openTab(/^NAT/);
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi inoltro' }));
    const picker = screen.getByLabelText<HTMLSelectElement>("Porta dell'inoltro 1");
    expect(Array.from(picker.options).map((option) => option.textContent)).toEqual([
      'Porta 1 «Trunk to SW-1» (192.168.1.1)',
      'Porta 1.10 (192.168.10.1)',
      'Porta 1.20 (192.168.20.1)',
      'Porta 1.30 (192.168.30.1)',
      'Porta 2 «To the Internet» (203.0.113.2)',
    ]);
    fireEvent.change(picker, { target: { value: '1.30' } });
    fireEvent.change(screen.getByLabelText("Indirizzo interno dell'inoltro 1"), { target: { value: '192.168.30.10' } });
    saveDevice();
    expect(toast.error).not.toHaveBeenCalled();
    expect(device('R-1').portForwards).toEqual([
      expect.objectContaining({ port: 1, vlan: 30, to: '192.168.30.10' }),
    ]);
  });

  it('a forward on a VLAN whose sub-interface is gone is said under its row, and not saved', () => {
    openInspector('R-1');
    openTab(/^NAT/);
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi inoltro' }));
    fireEvent.change(screen.getByLabelText("Porta dell'inoltro 1"), { target: { value: '1.30' } });
    fireEvent.change(screen.getByLabelText("Indirizzo interno dell'inoltro 1"), { target: { value: '192.168.30.10' } });
    openTab(/^Porte/);
    selectPort(1);
    fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.30' }));
    openTab(/^NAT/);
    expect(screen.getByText(/la porta 1 non ha la sottointerfaccia 1\.30/)).toBeInTheDocument();
    saveDevice();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('la porta 1 non ha la sottointerfaccia 1.30'));
  });
});

describe('InspectorModal — the switch, and the cable', () => {
  it('asks the native VLAN of a trunk port of SW-1, and saves it', () => {
    openInspector('SW-1');
    openTab(/^Porte/);
    selectPort(24);
    fireEvent.change(screen.getByLabelText('VLAN nativa'), { target: { value: '99' } });
    saveDevice();
    expect(device('SW-1').ports?.find((port) => port.id === 24)?.nativeVlan).toBe(99);
  });

  it('draws an access port of SW-1 as one, even with sub-interfaces a file left on it', () => {
    // (a file may keep them on a switch, where the engine ignores them)
    const switchPorts = device('SW-1').ports!.map((port) =>
      port.id === 1 ? { ...port, subinterfaces: [{ vlan: 20 }] } : port
    );
    store().loadTopology(
      store().devices.map((one) => (one.label === 'SW-1' ? { ...one, ports: switchPorts } : one)),
      store().connections
    );
    openInspector('SW-1');
    openTab(/^Porte/);
    const first = within(document.querySelector('.port-grid') as HTMLElement).getAllByRole('button')[0];
    expect(first).toHaveClass('port-box-access');
    expect(first).not.toHaveTextContent('T');
  });

  it('never offers a sub-interface as the end of a cable', async () => {
    const { default: ConnectionInspectorModal } = await import('./ConnectionInspectorModal');
    cleanup();
    const link = store().connections.find((c) => c.source === device('R-1').id || c.target === device('R-1').id)!;
    useUIStore.getState().setInspectorConnection(link);
    useUIStore.getState().openModal('connectionInspector');
    render(<ConnectionInspectorModal />);
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    const options = selects.flatMap((select) => Array.from(select.options).map((option) => option.value));
    expect(options).toContain('port:1');
    expect(options.filter((value) => /^port:\d+\.\d+$/.test(value))).toEqual([]);
  });
});
