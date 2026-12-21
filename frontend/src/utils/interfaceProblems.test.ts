import { describe, it, expect } from 'vitest';
import type { NetworkInterfaceCard, Port, SubInterface } from '@/types';
import {
  firstInterfaceProblem,
  nativeVlanProblem,
  nicProblems,
  portOverlapsSubinterface,
  portProblems,
  portsCarryAddress,
  readVlanText,
  subinterfaceProblems,
  tidyNic,
  tidyPort,
  vlanText,
} from './interfaceProblems';

const MASK = '255.255.255.0';
const port = (overrides: Partial<Port> = {}): Port => ({ id: 2, enabled: true, ...overrides });
const card = (overrides: Partial<NetworkInterfaceCard> = {}): NetworkInterfaceCard => ({
  id: 'nic-1',
  name: 'eth0',
  enabled: true,
  speed: 'auto',
  ip: '192.168.1.10',
  subnet: MASK,
  gateway: '192.168.1.1',
  ...overrides,
});

describe('what is wrong with a port as typed', () => {
  it('nothing, for a port with a good address, or with none', () => {
    expect(portProblems('Router', port({ ip: '192.168.10.1', subnet: MASK }))).toEqual({});
    expect(portProblems('Router', port({ ip: ' 192.168.10.1 ' }))).toEqual({});
    expect(portProblems('Firewall', port())).toEqual({});
  });

  it('an address or a mask that is not one, and a mask without an address', () => {
    expect(portProblems('Router', port({ ip: '192.168.10.999' })).address).toBe(
      '"192.168.10.999" non è un indirizzo IPv4 valido'
    );
    expect(portProblems('Router', port({ ip: '192.168.10.1', subnet: '255.255.255' })).address).toBe(
      '"255.255.255" non è una subnet mask valida'
    );
    expect(portProblems('Firewall', port({ subnet: MASK })).address).toBe(
      'Inserisci un indirizzo IP oppure svuota la subnet mask'
    );
  });

  it('the port of a switch has no address to be wrong', () => {
    expect(portProblems('Switch', port({ ip: 'nonsense', subnet: 'x' }))).toEqual({});
  });

  it('a DHCP range that cannot work on the address as typed; one left empty is not a problem', () => {
    const lan = { ip: '192.168.10.1', subnet: MASK };
    expect(portProblems('Router', port({ ...lan, dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } }))).toEqual({});
    expect(portProblems('Router', port({ ...lan, dhcpServer: { start: '10.0.0.5', end: '10.0.0.9' } })).pool).toBe(
      '10.0.0.5 è fuori dalla rete della porta (192.168.10.0/24)'
    );
    expect(portProblems('Router', port({ dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } })).pool).toMatch(
      /la porta non ha un indirizzo/
    );
    expect(portProblems('Router', port({ ...lan, dhcpServer: { start: ' ', end: '' } }))).toEqual({});
    // no mask typed: the range is read against the mask the port will be kept with
    expect(
      portProblems('Router', port({ ip: '192.168.10.1', dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } }))
    ).toEqual({});
  });

  it('a VLAN kept on a switch port that is not a VLAN number', () => {
    expect(portProblems('Switch', port({ portType: 'access', vlan: 5000 })).vlan).toBe(
      '5000 non è una VLAN: il numero va da 1 a 4094'
    );
    expect(portProblems('Switch', port({ portType: 'access', vlan: 4094 }))).toEqual({});
  });
});

describe('a port as it is kept', () => {
  it('trims, gives an address its mask, and takes both away together', () => {
    expect(tidyPort('Router', port({ ip: ' 192.168.10.1 ', subnet: ' 255.255.0.0 ', name: ' LAN ' }))).toMatchObject({
      ip: '192.168.10.1',
      subnet: '255.255.0.0',
      name: 'LAN',
    });
    expect(tidyPort('Firewall', port({ ip: '10.0.0.1' }))).toMatchObject({ ip: '10.0.0.1', subnet: MASK });
    const cleared = tidyPort('Router', port({ ip: '', subnet: MASK, name: ' ', description: '' }));
    expect(cleared.ip).toBeUndefined();
    expect(cleared.subnet).toBeUndefined();
    expect(cleared.name).toBeUndefined();
    expect(cleared.description).toBeUndefined();
  });

  it('keeps a DHCP range trimmed, and does not keep one left empty', () => {
    const lan = { ip: '192.168.10.1', subnet: MASK };
    expect(tidyPort('Router', port({ ...lan, dhcpServer: { start: ' 192.168.10.100', end: '192.168.10.199 ', gateway: '' } })).dhcpServer).toEqual({
      start: '192.168.10.100',
      end: '192.168.10.199',
    });
    expect(tidyPort('Router', port({ ...lan, dhcpServer: { start: '', end: ' ' } })).dhcpServer).toBeUndefined();
  });

  it('does not write address fields on the port of a switch', () => {
    const kept = tidyPort('Switch', port({ portType: 'access', vlan: 10, name: 'PC' }));
    expect('ip' in kept).toBe(false);
    expect('subnet' in kept).toBe(false);
    expect(kept).toMatchObject({ vlan: 10, name: 'PC' });
  });

  it('is the same port when there is nothing to tidy', () => {
    const tidy = port({ ip: '192.168.10.1', subnet: MASK, name: 'LAN', nat: true });
    expect(tidyPort('Router', tidy)).toBe(tidy);
    const plain = port({ portType: 'access' });
    expect(tidyPort('Switch', plain)).toBe(plain);
  });
});

describe('what is wrong with a card as typed', () => {
  it('nothing, for a card as the app makes it', () => {
    expect(nicProblems(card())).toEqual({});
    expect(nicProblems(card({ dns: ' 192.168.1.53 ' }))).toEqual({});
  });

  it('a card with no name', () => {
    expect(nicProblems(card({ name: '  ' })).name).toBe('La scheda deve avere un nome, per esempio eth0');
  });

  it('a DNS server that is not an address', () => {
    expect(nicProblems(card({ dns: 'srv-auth' })).dns).toBe(
      '"srv-auth" non è un indirizzo IPv4 valido: il server DNS si indica con il suo indirizzo'
    );
  });

  it('a DHCP range outside the network of the card', () => {
    expect(nicProblems(card({ dhcpServer: { start: '192.168.9.50', end: '192.168.9.59' } })).pool).toBe(
      '192.168.9.50 è fuori dalla rete della scheda (192.168.1.0/24)'
    );
    expect(nicProblems(card({ dhcpServer: { start: '192.168.1.50', end: '192.168.1.59' } }))).toEqual({});
  });

  it('on DHCP nothing typed before is looked at: none of it is kept', () => {
    expect(
      nicProblems(card({ dhcp: true, dns: 'srv-auth', dhcpServer: { start: 'x', end: 'y' } }))
    ).toEqual({});
  });
});

describe('a card as it is kept', () => {
  it('trims what was typed', () => {
    expect(tidyNic(card({ ip: ' 192.168.1.20 ', dns: ' 192.168.1.53 ', mac: ' ', description: ' uplink ' }))).toMatchObject({
      ip: '192.168.1.20',
      subnet: MASK,
      gateway: '192.168.1.1',
      dns: '192.168.1.53',
      description: 'uplink',
    });
    expect(tidyNic(card({ mac: ' ' })).mac).toBeUndefined();
    expect(tidyNic(card()).dhcp).toBeUndefined();
  });

  it('on DHCP has no address, DNS server or DHCP range of its own', () => {
    const kept = tidyNic(
      card({ dhcp: true, dns: '192.168.1.53', dhcpServer: { start: '192.168.1.50', end: '192.168.1.59' } })
    );
    expect(kept).toMatchObject({ dhcp: true, ip: '', subnet: '', gateway: '', name: 'eth0' });
    expect(kept.dns).toBeUndefined();
    expect(kept.dhcpServer).toBeUndefined();
  });

  it('keeps a DHCP range trimmed, and does not keep one left empty', () => {
    expect(tidyNic(card({ dhcpServer: { start: ' 192.168.1.100', end: '192.168.1.110 ' } })).dhcpServer).toEqual({
      start: '192.168.1.100',
      end: '192.168.1.110',
    });
    expect(tidyNic(card({ dhcpServer: { start: '', end: '' } })).dhcpServer).toBeUndefined();
  });

  it('is the same card when there is nothing to tidy', () => {
    const tidy = card({ mac: '02:00:00:00:00:01' });
    expect(tidyNic(tidy)).toBe(tidy);
  });
});

describe('the first thing wrong among the ports and the cards of a device', () => {
  it('is nothing when all is fine', () => {
    expect(firstInterfaceProblem('Router', [port({ ip: '192.168.10.1' })], [])).toBeUndefined();
    expect(firstInterfaceProblem('PC', [], [card()])).toBeUndefined();
  });

  it('names the port, or the card', () => {
    expect(firstInterfaceProblem('Router', [port({ id: 1 }), port({ id: 2, ip: 'abc' })], [])).toBe(
      'Porta 2: "abc" non è un indirizzo IPv4 valido'
    );
    expect(firstInterfaceProblem('Server', [], [card({ dns: 'srv' })])).toBe(
      'Scheda eth0: "srv" non è un indirizzo IPv4 valido: il server DNS si indica con il suo indirizzo'
    );
    expect(firstInterfaceProblem('Server', [], [card({ name: '' })])).toBe(
      'Scheda nic-1: La scheda deve avere un nome, per esempio eth0'
    );
  });

  it('two cards may not have one name', () => {
    expect(firstInterfaceProblem('Server', [], [card(), card({ id: 'nic-2', name: ' ETH0 ' })])).toBe(
      'Due schede si chiamano ETH0: ogni scheda ha un nome suo'
    );
    expect(firstInterfaceProblem('Server', [], [card(), card({ id: 'nic-2', name: 'eth1' })])).toBeUndefined();
  });
});

describe('the VLAN field of a switch port', () => {
  it('reads one number on an access port', () => {
    expect(readVlanText('access', '10')).toEqual({ vlan: 10 });
    expect(readVlanText('access', ' 4094 ')).toEqual({ vlan: 4094 });
    expect(readVlanText('access', '')).toEqual({ vlan: undefined });
  });

  it('reads a list on a trunk, however it is separated, and while it is being typed', () => {
    expect(readVlanText('trunk', '10, 20,30')).toEqual({ vlan: [10, 20, 30] });
    expect(readVlanText('trunk', '10 20;30')).toEqual({ vlan: [10, 20, 30] });
    expect(readVlanText('trunk', '10,')).toEqual({ vlan: [10] });
    expect(readVlanText('trunk', '10, 10')).toEqual({ vlan: [10] });
    expect(readVlanText('trunk', '  ')).toEqual({ vlan: undefined });
  });

  it('says what is not a VLAN', () => {
    expect(readVlanText('access', '5000').error).toBe('5000 non è una VLAN: il numero va da 1 a 4094');
    expect(readVlanText('access', '0').error).toBe('0 non è una VLAN: il numero va da 1 a 4094');
    expect(readVlanText('trunk', '10, venti').error).toBe('venti non è una VLAN: il numero va da 1 a 4094');
    expect(readVlanText('trunk', '10, 2.5').error).toBe('2.5 non è una VLAN: il numero va da 1 a 4094');
    expect(readVlanText('access', '10, 20').error).toBe(
      'Una porta di accesso sta in una sola VLAN: per più VLAN serve un trunk'
    );
  });

  it('shows the VLAN a port has', () => {
    expect(vlanText(undefined)).toBe('');
    expect(vlanText(10)).toBe('10');
    expect(vlanText([10, 20, 30])).toBe('10, 20, 30');
  });
});

describe('which ports carry an address', () => {
  it('the same types the engine routes with, whatever the template calls them', () => {
    for (const type of ['Router', 'Firewall', 'Edge Router', 'Branch firewall', 'router']) {
      expect(portsCarryAddress(type)).toBe(true);
    }
    for (const type of ['Switch', 'PC', 'Server', 'Cloud', 'AccessPoint']) {
      expect(portsCarryAddress(type)).toBe(false);
    }
  });

  it('a custom router gets its address checked and tidied like a router', () => {
    expect(portProblems('Edge Router', port({ ip: '192.168.10.999' })).address).toBe(
      '"192.168.10.999" non è un indirizzo IPv4 valido'
    );
    expect(tidyPort('Edge Router', port({ ip: ' 192.168.10.1 ' }))).toMatchObject({
      ip: '192.168.10.1',
      subnet: MASK,
    });
  });
});

describe('the native VLAN of a trunk', () => {
  it('is fine from 1 to 4094, or not set', () => {
    expect(nativeVlanProblem(undefined)).toBeUndefined();
    expect(nativeVlanProblem(1)).toBeUndefined();
    expect(nativeVlanProblem(4094)).toBeUndefined();
  });

  it('says what is not a VLAN', () => {
    for (const value of [0, 4095, -3, 2.5, Number.NaN]) {
      expect(nativeVlanProblem(value)).toMatch(/non è una VLAN/);
    }
  });

  it('is read on a switch port and refuses the device save', () => {
    expect(portProblems('Switch', port({ portType: 'trunk', nativeVlan: 5000 })).nativeVlan).toMatch(/5000/);
    expect(portProblems('Switch', port({ portType: 'trunk', nativeVlan: 99 }))).toEqual({});
    expect(firstInterfaceProblem('Switch', [port({ id: 24, portType: 'trunk', nativeVlan: 0 })], [])).toMatch(
      /^Porta 24: /
    );
  });
});

describe('what is wrong with a sub-interface as typed', () => {
  const sub = (overrides: Partial<SubInterface> = {}): SubInterface => ({
    vlan: 10,
    ip: '192.168.10.1',
    subnet: MASK,
    ...overrides,
  });
  const stick = (...subs: SubInterface[]): Port =>
    port({ id: 1, ip: '192.168.1.1', subnet: MASK, subinterfaces: subs });
  const check = (ports: Port[], index = 0, nics: NetworkInterfaceCard[] = [], type = 'Router') =>
    subinterfaceProblems(type, ports, ports[0], index, nics);

  it('nothing, for one with a good address, or with none', () => {
    expect(check([stick(sub())])).toEqual({});
    expect(check([stick(sub({ ip: undefined, subnet: undefined }))])).toEqual({});
    expect(check([stick(sub({ subnet: undefined }))])).toEqual({});
  });

  it('a VLAN that is not one', () => {
    for (const vlan of [0, 4095, 2.5]) {
      expect(check([stick(sub({ vlan }))]).vlan).toBe(`${vlan} non è una VLAN: il numero va da 1 a 4094`);
    }
  });

  it('a VLAN left empty, or typed as no number at all, says a number is needed, with nothing blank in front', () => {
    expect(check([stick(sub({ vlan: Number.NaN }))]).vlan).toBe(
      'Serve un numero di VLAN da 1 a 4094'
    );
  });

  it('a VLAN twice on a port, said on both', () => {
    const ports = [stick(sub(), sub({ ip: '192.168.11.1' }))];
    expect(check(ports, 0).vlan).toBe('La VLAN 10 ha già una sottointerfaccia su questa porta');
    expect(check(ports, 1).vlan).toBe('La VLAN 10 ha già una sottointerfaccia su questa porta');
    // the same VLAN on another port is another interface
    const other = port({ id: 2, ip: '10.0.0.1', subnet: MASK, subinterfaces: [sub({ ip: '192.168.12.1' })] });
    expect(check([stick(sub()), other], 0).vlan).toBeUndefined();
  });

  it('an address or a mask that is not one, and a mask without an address', () => {
    expect(check([stick(sub({ ip: '192.168.10.999' }))]).address).toBe('"192.168.10.999" non è un indirizzo IPv4 valido');
    expect(check([stick(sub({ subnet: '255.255.255' }))]).address).toBe('"255.255.255" non è una subnet mask valida');
    expect(check([stick(sub({ ip: '', subnet: MASK }))]).address).toBe(
      'Inserisci un indirizzo IP oppure svuota la subnet mask'
    );
  });

  it('a DHCP range that does not fit its network; one left empty is not a problem', () => {
    const range = (start: string, end: string) => check([stick(sub({ dhcpServer: { start, end } }))]);
    expect(range('192.168.10.100', '192.168.10.199')).toEqual({});
    expect(range('192.168.20.5', '192.168.20.9').pool).toMatch(/192\.168\.20\.5/);
    expect(range(' ', '')).toEqual({});
    // a pool needs an address to be read against
    expect(check([stick(sub({ ip: undefined, subnet: undefined, dhcpServer: { start: '192.168.10.5', end: '192.168.10.9' } }))]).pool).toBeDefined();
  });

  it('a network equal to, or inside, or around the network of another interface of the device', () => {
    const port2 = (ip: string, subnet = MASK) => port({ id: 2, ip, subnet });
    // equal, to another port
    expect(check([stick(sub()), port2('192.168.10.1')]).overlap).toBe(
      '192.168.10.0/24 si sovrappone a porta 2 (192.168.10.0/24): due interfacce dello stesso dispositivo non possono stare nella stessa rete'
    );
    // inside a wider network of another port, and around a narrower one
    expect(check([stick(sub()), port2('192.168.0.1', '255.255.0.0')]).overlap).toMatch(/porta 2 \(192\.168\.0\.0\/16\)/);
    expect(check([stick(sub({ subnet: '255.255.0.0', ip: '192.168.0.1' })), port2('192.168.10.1')]).overlap).toBeDefined();
    // the parent port itself
    expect(check([stick(sub({ ip: '192.168.1.5' }))]).overlap).toMatch(/porta 1 \(192\.168\.1\.0\/24\)/);
    // another sub-interface, on the same port or on another
    expect(check([stick(sub(), sub({ vlan: 20, ip: '192.168.10.9' }))], 1).overlap).toMatch(/porta 1\.10/);
    const elsewhere = port({ id: 3, subinterfaces: [sub({ vlan: 30, ip: '192.168.10.77' })] });
    expect(check([stick(sub()), elsewhere]).overlap).toMatch(/porta 3\.30/);
    // a card
    const card0 = card({ ip: '192.168.10.50', subnet: MASK });
    expect(check([stick(sub())], 0, [card0]).overlap).toMatch(/scheda eth0/);
  });

  it('no overlap with a network apart, with itself, or when it has no address yet', () => {
    expect(check([stick(sub()), port({ id: 2, ip: '192.168.11.1', subnet: MASK })]).overlap).toBeUndefined();
    expect(check([stick(sub(), sub({ vlan: 20, ip: '192.168.20.1' }))], 0).overlap).toBeUndefined();
    expect(check([stick(sub({ ip: undefined, subnet: undefined })), port({ id: 2 })]).overlap).toBeUndefined();
  });

  it('one that has no address and a port with none are not the same network', () => {
    const noAddress = port({ id: 1, subinterfaces: [sub({ ip: undefined, subnet: undefined }), sub({ vlan: 20, ip: undefined })] });
    expect(subinterfaceProblems('Router', [noAddress], noAddress, 0).overlap).toBeUndefined();
  });

  it('is part of the notice that refuses to save the device', () => {
    const bad = [stick(sub(), sub({ vlan: 20, ip: '192.168.10.9' }))];
    expect(firstInterfaceProblem('Router', bad, [])).toMatch(/^Porta 1\.10: 192\.168\.10\.0\/24 si sovrappone/);
    expect(firstInterfaceProblem('Router', [stick(sub(), sub({ vlan: 20, ip: '192.168.20.1' }))], [])).toBeUndefined();
  });

  it('a port on the network of a sub-interface, said from the side of the port; two ports are not looked at', () => {
    const port2 = (ip: string, subnet = MASK) => port({ id: 2, ip, subnet });
    const ports = [stick(sub()), port2('192.168.10.9')];
    expect(portOverlapsSubinterface('Router', ports, 2)).toBe(
      '192.168.10.0/24 si sovrappone a porta 1.10 (192.168.10.0/24): due interfacce dello stesso dispositivo non possono stare nella stessa rete'
    );
    // the notice that refuses to save the device says so too
    expect(firstInterfaceProblem('Router', ports, [])).toBeDefined();
    // its own sub-interfaces, and a wider network around one
    expect(portOverlapsSubinterface('Router', [stick(sub({ ip: '192.168.1.9' }))], 1)).toMatch(/porta 1\.10/);
    expect(portOverlapsSubinterface('Router', [stick(sub()), port2('192.168.0.1', '255.255.0.0')], 2)).toMatch(
      /^192\.168\.0\.0\/16 si sovrappone a porta 1\.10/
    );
    // another port, a network apart, a port with no address, a switch
    expect(portOverlapsSubinterface('Router', [stick(sub()), port2('192.168.1.9')], 2)).toBeUndefined();
    expect(portOverlapsSubinterface('Router', [stick(sub()), port2('192.168.11.1')], 2)).toBeUndefined();
    expect(portOverlapsSubinterface('Router', [stick(sub()), port({ id: 2 })], 2)).toBeUndefined();
    expect(portOverlapsSubinterface('Switch', ports, 2)).toBeUndefined();
  });

  it('the notice names a sub-interface without a good VLAN by its place on the port', () => {
    expect(firstInterfaceProblem('Router', [stick(sub({ vlan: 0 }))], [])).toBe(
      'Porta 1, sottointerfaccia 1: 0 non è una VLAN: il numero va da 1 a 4094'
    );
    const blank = [stick(sub(), sub({ vlan: Number.NaN, ip: '192.168.20.1' }))];
    expect(firstInterfaceProblem('Router', blank, [])).toBe(
      'Porta 1, sottointerfaccia 2: Serve un numero di VLAN da 1 a 4094'
    );
  });

  it('on a switch they are not looked at: they are kept and ignored', () => {
    expect(firstInterfaceProblem('Switch', [stick(sub({ ip: 'nonsense' }))], [])).toBeUndefined();
  });

  it('works on a custom router type', () => {
    expect(check([stick(sub({ ip: 'nonsense' }))], 0, [], 'Edge Router').address).toBeDefined();
  });
});

describe('a port with sub-interfaces as the device keeps it', () => {
  const sub = (overrides: Partial<SubInterface> = {}): SubInterface => ({ vlan: 10, ...overrides });

  it('trims the notes, completes an address with its mask, drops an empty range', () => {
    const tidy = tidyPort(
      'Router',
      port({
        id: 1,
        subinterfaces: [
          sub({ ip: ' 192.168.10.1 ', description: '  staff  ', dhcpServer: { start: ' ', end: '' } }),
          sub({ vlan: 20, ip: '', subnet: '255.255.0.0' }),
          sub({ vlan: 30, ip: '192.168.30.1', subnet: ' 255.255.255.0 ', dhcpServer: { start: ' 192.168.30.5', end: '192.168.30.9 ' } }),
        ],
      })
    );
    expect(tidy.subinterfaces).toEqual([
      { vlan: 10, ip: '192.168.10.1', subnet: MASK, description: 'staff' },
      { vlan: 20 },
      { vlan: 30, ip: '192.168.30.1', subnet: MASK, dhcpServer: { start: '192.168.30.5', end: '192.168.30.9' } },
    ]);
  });

  it('keeps the same object when nothing changes, and has no list when none is left', () => {
    const kept = port({ id: 1, subinterfaces: [sub({ ip: '192.168.10.1', subnet: MASK, nat: true, enabled: false })] });
    expect(tidyPort('Router', kept)).toBe(kept);
    expect(tidyPort('Firewall', port({ id: 1, subinterfaces: [] })).subinterfaces).toBeUndefined();
  });

  it('leaves the sub-interfaces of a switch port as they are', () => {
    const odd = port({ id: 1, subinterfaces: [sub({ ip: ' 1.1.1.1 ' })] });
    expect(tidyPort('Switch', odd)).toBe(odd);
  });
});
