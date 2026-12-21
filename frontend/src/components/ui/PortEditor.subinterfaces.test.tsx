/**
 * PortEditor and PortGrid — the sub-interfaces of a router or firewall port
 * (a router on a stick) and the native VLAN of a switch trunk, typed straight
 * into the form of the window: the same fields as the port, the problems said
 * under them, and what the engine reads from the result. And the lines of the
 * sub-interfaces in the ports overview of the first screen.
 */

import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { NetworkDevice, Port } from '@/types';
import { listInterfaces, portVlanMode } from '@/engine';
import { firstInterfaceProblem, tidyPort } from '@/utils/interfaceProblems';
import PortEditor from './PortEditor';
import PortGrid from './PortGrid';
import { RoutedPortsOverview } from './PortsOverview';

const MASK = '255.255.255.0';

/** The editor over a port kept as the window keeps it; `others` are the rest of the ports of the device */
function renderEditor(start: Port, deviceType: string, others: Port[] = []) {
  const state = { port: start };
  function Harness() {
    const [port, setPort] = useState(start);
    return (
      <PortEditor
        port={port}
        deviceType={deviceType}
        ports={[port, ...others]}
        onChange={(patch) => {
          state.port = { ...state.port, ...patch };
          setPort(state.port);
        }}
      />
    );
  }
  render(<Harness />);
  return { port: () => state.port, kept: () => tidyPort(deviceType, state.port) };
}

const row = (name: string) => within(screen.getByRole('group', { name }));
const addSub = () => fireEvent.click(screen.getByRole('button', { name: 'Aggiungi una sottointerfaccia' }));

describe('PortEditor — sub-interfaces', () => {
  it('offers them on router and firewall ports, not on switch ports', () => {
    for (const deviceType of ['Router', 'Firewall', 'Edge Router']) {
      const { unmount } = render(
        <PortEditor port={{ id: 1, enabled: true }} deviceType={deviceType} onChange={() => {}} />
      );
      expect(screen.getByRole('region', { name: 'Sottointerfacce' })).toBeInTheDocument();
      unmount();
    }
    render(<PortEditor port={{ id: 1, enabled: true }} deviceType="Switch" onChange={() => {}} />);
    expect(screen.queryByRole('region', { name: 'Sottointerfacce' })).not.toBeInTheDocument();
  });

  it('says there are none, and adds one with the first free VLAN of 10, 20, 30…', () => {
    const { port } = renderEditor({ id: 1, enabled: true, ip: '192.168.1.1', subnet: MASK }, 'Router');
    expect(screen.getByText(/Nessuna sottointerfaccia/)).toBeInTheDocument();
    addSub();
    addSub();
    expect(port().subinterfaces?.map((sub) => sub.vlan)).toEqual([10, 20]);
    expect(screen.getByRole('group', { name: 'Porta 1.10' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Porta 1.20' })).toBeInTheDocument();
    // the address of the port is for the untagged traffic, and it says so
    expect(screen.getByTestId('untagged-hint')).toBeInTheDocument();
  });

  it('types the address, the mask, NAT and the notes of one sub-interface into the form', () => {
    const { port, kept } = renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    const second = row('Porta 1.20');
    fireEvent.change(second.getByLabelText('Indirizzo IP'), { target: { value: ' 192.168.20.1 ' } });
    fireEvent.change(second.getByLabelText('Subnet mask'), { target: { value: MASK } });
    fireEvent.click(second.getByLabelText('NAT attivo'));
    fireEvent.change(second.getByLabelText('Note / descrizione'), { target: { value: ' Uffici ' } });
    expect(port().subinterfaces?.[0]).toEqual({ vlan: 10 });
    expect(port().subinterfaces?.[1]).toMatchObject({ vlan: 20, nat: true });
    expect(kept().subinterfaces?.[1]).toEqual({
      vlan: 20,
      ip: '192.168.20.1',
      subnet: MASK,
      nat: true,
      description: 'Uffici',
    });
  });

  it('a sub-interface switched off is kept as enabled: false, and on again as nothing', () => {
    const { port } = renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }, 'Router');
    const sub = row('Porta 1.10');
    fireEvent.click(sub.getByLabelText('Sottointerfaccia attiva'));
    expect(port().subinterfaces?.[0].enabled).toBe(false);
    fireEvent.click(sub.getByLabelText('Sottointerfaccia attiva'));
    expect(port().subinterfaces?.[0]).toEqual({ vlan: 10 });
  });

  it('changes the VLAN as it is typed, and refuses what is not a VLAN or is already there', () => {
    const { port } = renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    const second = within(screen.getByTestId('subinterface-1'));
    fireEvent.change(second.getByLabelText('Numero VLAN'), { target: { value: '10' } });
    expect(port().subinterfaces?.[1].vlan).toBe(10);
    expect(second.getByText(/La VLAN 10 ha già una sottointerfaccia/)).toBeInTheDocument();

    const first = within(screen.getByTestId('subinterface-0'));
    fireEvent.change(first.getByLabelText('Numero VLAN'), { target: { value: '5000' } });
    expect(first.getByText(/5000 non è una VLAN/)).toBeInTheDocument();
    fireEvent.change(first.getByLabelText('Numero VLAN'), { target: { value: 'x1' } });
    expect(Number.isNaN(port().subinterfaces?.[0].vlan)).toBe(true);
  });

  it('says under the VLAN field that the number is the one on the trunk of the switch', () => {
    renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] }, 'Router');
    for (const name of ['Porta 1.10', 'Porta 1.20']) {
      const field = row(name).getByLabelText('Numero VLAN').closest('div') as HTMLElement;
      expect(within(field).getByText('Un numero da 1 a 4094, lo stesso del trunk dello switch.')).toBeInTheDocument();
    }
  });

  it('a VLAN field left empty says a number is needed; one typed wrong says what was typed', () => {
    const { port } = renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }, 'Router');
    const block = within(screen.getByTestId('subinterface-0'));
    fireEvent.change(block.getByLabelText('Numero VLAN'), { target: { value: '' } });
    expect(block.getByRole('alert')).toHaveTextContent(/^Serve un numero di VLAN da 1 a 4094$/);
    fireEvent.change(block.getByLabelText('Numero VLAN'), { target: { value: 'abc' } });
    expect(block.getByRole('alert')).toHaveTextContent(/^abc non è una VLAN: il numero va da 1 a 4094$/);
    fireEvent.change(block.getByLabelText('Numero VLAN'), { target: { value: ' 12x ' } });
    expect(block.getByRole('alert')).toHaveTextContent(/^12x non è una VLAN: il numero va da 1 a 4094$/);
    expect(Number.isNaN(port().subinterfaces?.[0].vlan)).toBe(true);
  });

  it('says what is wrong with an address, and with a network another interface already has', () => {
    renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10, ip: '192.168.10.1', subnet: MASK }, { vlan: 20 }] },
      'Router',
      [{ id: 2, enabled: true, ip: '192.168.10.9', subnet: MASK }]
    );
    // port 2 already holds 192.168.10.0/24
    expect(row('Porta 1.10').getByText(/192\.168\.10\.0\/24 si sovrappone a porta 2/)).toBeInTheDocument();
    fireEvent.change(row('Porta 1.20').getByLabelText('Indirizzo IP'), { target: { value: '300.1.1.1' } });
    expect(row('Porta 1.20').getByText(/non è un indirizzo IPv4 valido/)).toBeInTheDocument();
  });

  it('a firewall asks for the zone of each sub-interface, a router does not', () => {
    const { port } = renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }, 'Firewall');
    fireEvent.change(row('Porta 1.10').getByLabelText('Zona di sicurezza'), { target: { value: 'dmz' } });
    expect(port().subinterfaces?.[0].securityZone).toBe('dmz');
    fireEvent.change(row('Porta 1.10').getByLabelText('Zona di sicurezza'), { target: { value: '' } });
    expect(port().subinterfaces?.[0].securityZone).toBeUndefined();
  });

  it('a router does not offer the zone', () => {
    renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }, 'Router');
    expect(row('Porta 1.10').queryByLabelText('Zona di sicurezza')).not.toBeInTheDocument();
  });

  it('switches a DHCP server on a sub-interface on, with the range of its own network', () => {
    const { port, kept } = renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10, ip: '192.168.10.1', subnet: MASK }] },
      'Router'
    );
    fireEvent.click(row('Porta 1.10').getByLabelText('Server DHCP attivo'));
    expect(port().subinterfaces?.[0].dhcpServer).toEqual({ start: '192.168.10.100', end: '192.168.10.199' });
    // the pool is read against the network of the sub-interface: a range outside it is refused, with its name
    fireEvent.change(row('Porta 1.10').getByLabelText('Primo indirizzo'), { target: { value: '10.9.9.1' } });
    fireEvent.change(row('Porta 1.10').getByLabelText('Ultimo indirizzo'), { target: { value: '10.9.9.9' } });
    expect(row('Porta 1.10').getByText(/fuori dalla rete della porta 1\.10/)).toBeInTheDocument();
    expect(kept().subinterfaces?.[0].dhcpServer).toBeDefined();
  });

  it('removes one, and the last one removed leaves the port with none', () => {
    const { port } = renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.10' }));
    expect(port().subinterfaces).toEqual([{ vlan: 20 }]);
    expect(screen.queryByRole('group', { name: 'Porta 1.10' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.20' }));
    expect(port().subinterfaces).toBeUndefined();
  });

  it('the bin says what it deletes, as the other bins of the window do', () => {
    const { port } = renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }, 'Router');
    const bin = screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.10' });
    expect(bin).toHaveAttribute('title', 'Elimina la sottointerfaccia');
    // one with no VLAN is named by its place among those of the port
    fireEvent.change(row('Porta 1.10').getByLabelText('Numero VLAN'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1 della porta 1' }));
    expect(port().subinterfaces).toBeUndefined();
  });

  it('a block without a good VLAN is named by its place, as the notice that refuses to save names it', () => {
    renderEditor({ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }, { vlan: 30 }] }, 'Router');
    fireEvent.change(row('Porta 1.20').getByLabelText('Numero VLAN'), { target: { value: '' } });
    fireEvent.change(row('Porta 1.30').getByLabelText('Numero VLAN'), { target: { value: '5000' } });
    // two blocks with no VLAN are told apart, and none of them is called new: they were there
    expect(screen.getByRole('heading', { name: 'Porta 1, sottointerfaccia 2' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Porta 1, sottointerfaccia 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 2 della porta 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 3 della porta 1' })).toBeInTheDocument();
    expect(screen.queryByText(/nuova/)).not.toBeInTheDocument();
    expect(firstInterfaceProblem('Router', [{ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: Number.NaN }] }], [])).toBe(
      'Porta 1, sottointerfaccia 2: Serve un numero di VLAN da 1 a 4094'
    );
  });

  it('what is typed reads the way the engine reads it: one more interface after the port', () => {
    const { kept } = renderEditor({ id: 1, enabled: true, ip: '192.168.1.1', subnet: MASK }, 'Router');
    addSub();
    fireEvent.change(row('Porta 1.10').getByLabelText('Indirizzo IP'), { target: { value: '192.168.10.1' } });
    const router: NetworkDevice = {
      id: 'r',
      type: 'Router',
      label: 'R',
      ip: '',
      subnet: '',
      gateway: '',
      position: { x: 0, y: 0 },
      ports: [kept()],
    };
    expect(listInterfaces(router).map((iface) => iface.key)).toEqual(['port:1', 'port:1.10']);
  });
});

describe('PortEditor — each sub-interface keeps its own block', () => {
  const removeFirst = () => fireEvent.click(screen.getByRole('button', { name: 'Elimina la sottointerfaccia 1.10' }));

  it('removing one leaves the VLAN typed in the next where it was typed', () => {
    const { port } = renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    fireEvent.change(within(screen.getByTestId('subinterface-1')).getByLabelText('Numero VLAN'), {
      target: { value: 'abc' },
    });
    removeFirst();
    expect(port().subinterfaces).toHaveLength(1);
    expect(Number.isNaN(port().subinterfaces?.[0].vlan)).toBe(true);
    // the field still shows what was typed in it, not the VLAN of the one removed
    expect(within(screen.getByTestId('subinterface-0')).getByLabelText('Numero VLAN')).toHaveValue('abc');
  });

  it('removing one does not hand its switched-off DHCP range to the next', () => {
    const { port } = renderEditor(
      {
        id: 1,
        enabled: true,
        subinterfaces: [
          {
            vlan: 10,
            ip: '192.168.10.1',
            subnet: MASK,
            dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' },
          },
          { vlan: 20, ip: '192.168.20.1', subnet: MASK },
        ],
      },
      'Router'
    );
    // switched off, the range of 1.10 is put aside: the tick put back would give it back
    fireEvent.click(row('Porta 1.10').getByLabelText('Server DHCP attivo'));
    removeFirst();
    fireEvent.click(row('Porta 1.20').getByLabelText('Server DHCP attivo'));
    // 1.20 starts from a range of its own network
    expect(port().subinterfaces?.[0].dhcpServer).toEqual({ start: '192.168.20.100', end: '192.168.20.199' });
    expect(row('Porta 1.20').queryByRole('alert')).not.toBeInTheDocument();
  });

  it('removing one leaves the fields of the others as they are, not drawn again', () => {
    renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    const address = row('Porta 1.20').getByLabelText('Indirizzo IP');
    removeFirst();
    expect(row('Porta 1.20').getByLabelText('Indirizzo IP')).toBe(address);
  });

  it('typing in a field keeps the field and its focus', () => {
    renderEditor(
      { id: 1, enabled: true, subinterfaces: [{ vlan: 10 }, { vlan: 20 }] },
      'Router'
    );
    const fieldOfSecond = (label: string) =>
      within(screen.getByTestId('subinterface-1')).getByLabelText(label);
    for (const [label, typed] of [
      ['Numero VLAN', '2'],
      ['Numero VLAN', '25'],
      ['Indirizzo IP', '192.168.25.1'],
      ['Subnet mask', MASK],
      ['Note / descrizione', 'Uffici'],
    ]) {
      const field = fieldOfSecond(label);
      field.focus();
      fireEvent.change(field, { target: { value: typed } });
      expect(fieldOfSecond(label)).toBe(field);
      expect(field).toHaveFocus();
      expect(field).toHaveValue(typed);
    }
  });
});

describe('PortEditor — native VLAN of a trunk', () => {
  const NATIVE = 'VLAN nativa';

  it('is asked on a trunk port of a switch, and on nothing else', () => {
    renderEditor({ id: 24, enabled: true, portType: 'trunk', vlan: [] }, 'Switch');
    expect(screen.getByLabelText(NATIVE)).toBeInTheDocument();
  });

  it('is not asked on an access port, or on a router', () => {
    renderEditor({ id: 1, enabled: true, portType: 'access', vlan: 10 }, 'Switch');
    expect(screen.queryByLabelText(NATIVE)).not.toBeInTheDocument();
  });

  it('is kept as a number the engine reads; 1 and nothing are the default and are not kept', () => {
    const { port } = renderEditor({ id: 24, enabled: true, portType: 'trunk', vlan: [] }, 'Switch');
    fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: '99' } });
    expect(port().nativeVlan).toBe(99);
    expect(portVlanMode(port())).toMatchObject({ kind: 'trunk', native: 99 });
    fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: '1' } });
    expect(port().nativeVlan).toBeUndefined();
    fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: '' } });
    expect(port().nativeVlan).toBeUndefined();
  });

  it('refuses what is not a VLAN and leaves the port as it was', () => {
    const { port } = renderEditor(
      { id: 24, enabled: true, portType: 'trunk', vlan: [], nativeVlan: 99 },
      'Switch'
    );
    expect(screen.getByLabelText(NATIVE)).toHaveValue('99');
    fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: '5000' } });
    expect(screen.getByText(/5000 non è una VLAN/)).toBeInTheDocument();
    expect(port().nativeVlan).toBe(99);
  });

  it('refuses a list, saying the native VLAN is one: the port is a trunk already', () => {
    const { port } = renderEditor(
      { id: 24, enabled: true, portType: 'trunk', vlan: [10, 20], nativeVlan: 99 },
      'Switch'
    );
    for (const typed of ['10, 20', '10 20']) {
      fireEvent.change(screen.getByLabelText(NATIVE), { target: { value: typed } });
      expect(screen.getByRole('alert')).toHaveTextContent('La VLAN nativa è una sola: scrivi un numero da 1 a 4094');
      expect(screen.queryByText(/porta di accesso/)).not.toBeInTheDocument();
      expect(port().nativeVlan).toBe(99);
    }
  });

  it('turning the port into an access port drops its native VLAN', () => {
    const { port } = renderEditor(
      { id: 24, enabled: true, portType: 'trunk', vlan: [10, 20], nativeVlan: 99 },
      'Switch'
    );
    fireEvent.change(screen.getByLabelText('Modalità della porta'), { target: { value: 'access' } });
    expect(port().portType).toBe('access');
    expect(port().nativeVlan).toBeUndefined();
  });
});

describe('RoutedPortsOverview — the line of a sub-interface', () => {
  const ports: Port[] = [
    { id: 3, enabled: true, subinterfaces: [{ vlan: 10, ip: '192.168.10.1', subnet: MASK }] },
  ];
  /** The column «Collegata a» of the line of sub-interface 3.10 */
  const linkedOf3_10 = (linkedPorts: ReadonlyMap<number, string>) => {
    render(<RoutedPortsOverview ports={ports} showZone={false} linkedPorts={linkedPorts} onOpenPort={() => {}} />);
    return within(screen.getByTestId('overview-sub-3.10')).getAllByRole('cell')[2];
  };

  it('says it uses the cable of its port when the port has one', () => {
    expect(linkedOf3_10(new Map([[3, 'SW-1 (porta 24)']]))).toHaveTextContent('con etichetta, sul cavo della porta 3');
  });

  it('names no cable when its port has none', () => {
    const cell = linkedOf3_10(new Map());
    expect(cell).toHaveTextContent(/^—$/);
    expect(cell).not.toHaveTextContent(/cavo/);
  });
});

describe('PortGrid — a port with sub-interfaces', () => {
  const grid = (ports: Port[], deviceType = 'Router') =>
    render(<PortGrid ports={ports} deviceType={deviceType} selectedPortId={null} onPortSelect={() => {}} />);

  it('is drawn as a trunk, with the letter T and the colour of one, and says how many it has', () => {
    grid([
      { id: 1, enabled: true, portType: 'lan', subinterfaces: [{ vlan: 10 }, { vlan: 20 }, { vlan: 30 }] },
      { id: 2, enabled: true, portType: 'wan' },
    ]);
    const [first, second] = screen.getAllByRole('button');
    expect(first).toHaveClass('port-box-trunk');
    expect(first).toHaveTextContent('T');
    expect(first).toHaveAttribute('title', expect.stringContaining('3 sottointerfacce'));
    expect(second).not.toHaveClass('port-box-trunk');
    expect(second).toHaveTextContent('W');
  });

  it('a port with sub-interfaces and no mode still shows the T', () => {
    grid([{ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }]);
    expect(screen.getByRole('button')).toHaveTextContent('T');
  });

  it('a disabled one stays grey', () => {
    grid([{ id: 1, enabled: false, portType: 'lan', subinterfaces: [{ vlan: 10 }] }]);
    expect(screen.getByRole('button')).toHaveClass('port-box-disabled');
  });

  it('on a switch they are ignored, as the engine ignores them: an access port stays one', () => {
    grid(
      [
        { id: 1, enabled: true, portType: 'access', vlan: 10, subinterfaces: [{ vlan: 20 }] },
        { id: 2, enabled: true, subinterfaces: [{ vlan: 30 }, { vlan: 40 }] },
      ],
      'Switch'
    );
    const [first, second] = screen.getAllByRole('button');
    expect(first).toHaveClass('port-box-access');
    expect(first).not.toHaveClass('port-box-trunk');
    expect(first).toHaveTextContent(/^1A$/);
    expect(first).toHaveAttribute('title', 'Porta 1 — VLAN 10');
    // a port with no VLAN of its own says nothing of them under the pointer either
    expect(second).not.toHaveClass('port-box-trunk');
    expect(second).not.toHaveTextContent('T');
    expect(second.getAttribute('title')).not.toMatch(/sottointerfacc/);
  });

  it('on a custom router type they count, as the engine counts them', () => {
    grid([{ id: 1, enabled: true, subinterfaces: [{ vlan: 10 }] }], 'Edge Router');
    expect(screen.getByRole('button')).toHaveClass('port-box-trunk');
    expect(screen.getByRole('button')).toHaveAttribute('title', 'Porta 1 — 1 sottointerfaccia');
  });
});
