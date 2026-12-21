/**
 * The words that name a sub-interface of a router port (`porta 1.10`): in the
 * interface labels, in what is wrong with its DHCP range, and in what is
 * wrong with a port forward that names its VLAN.
 */

import { describe, it, expect } from 'vitest';
import { listInterfaces } from '@/engine';
import { device, port } from '@/test/networkFixtures';
import { interfaceOptionLabel, interfaceShortLabel } from './interfaceLabels';
import {
  firstPoolProblem,
  poolProblemLabel,
  poolStatusText,
  subPoolProblemText,
  subSuggestedPool,
} from './dhcpLabels';
import { forwardProblemText } from './networkConfigValidation';

const MASK = '255.255.255.0';

const router = device({
  id: 'r1',
  label: 'R-1',
  type: 'Router',
  ports: [
    port(1, {
      ip: '192.168.1.1',
      subnet: MASK,
      subinterfaces: [
        { vlan: 10, ip: '192.168.10.1', subnet: MASK, dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } },
        { vlan: 20 },
      ],
    }),
  ],
});

describe('interface labels of a sub-interface', () => {
  const [, ten] = listInterfaces(router);

  it('is `porta 1.10` in a sentence, and `Porta 1.10 (address)` in a list', () => {
    expect(interfaceShortLabel(ten)).toBe('porta 1.10');
    expect(interfaceOptionLabel(ten)).toBe('Porta 1.10 (192.168.10.1)');
  });
});

describe('DHCP range of a sub-interface', () => {
  const [, ten] = listInterfaces(router);

  it('is called a port 1.10, never a card, when it cannot work', () => {
    expect(poolProblemLabel({ code: 'no-address', text: '' }, ten, { start: '', end: '' })).toBe(
      'la porta 1.10 non ha un indirizzo: gli indirizzi da assegnare sono quelli della sua rete'
    );
    expect(
      poolProblemLabel(
        { code: 'outside', text: '', value: '10.0.0.1', network: '192.168.10.0/24' },
        ten,
        { start: '', end: '' }
      )
    ).toBe('10.0.0.1 è fuori dalla rete della porta 1.10 (192.168.10.0/24)');
  });

  it('says so in the notice that refuses to save the device', () => {
    const broken = device({
      ...router,
      ports: [
        port(1, {
          subinterfaces: [
            { vlan: 10, ip: '192.168.10.1', subnet: MASK, dhcpServer: { start: '10.0.0.1', end: '10.0.0.9' } },
          ],
        }),
      ],
    });
    expect(firstPoolProblem(broken)).toBe(
      'Porta 1.10, server DHCP: 10.0.0.1 è fuori dalla rete della porta 1.10 (192.168.10.0/24)'
    );
  });

  it('is read against the network of the sub-interface as typed in the form', () => {
    const sub = { vlan: 10, ip: '192.168.10.1', subnet: MASK };
    expect(subPoolProblemText('Router', 1, sub, { start: '192.168.10.100', end: '192.168.10.199' })).toBeUndefined();
    expect(subPoolProblemText('Router', 1, sub, { start: '192.168.20.1', end: '192.168.20.9' })).toContain(
      'fuori dalla rete della porta 1.10'
    );
    expect(subSuggestedPool('Router', 1, sub)).toEqual({ start: '192.168.10.100', end: '192.168.10.199' });
    expect(subSuggestedPool('Router', 1, { vlan: 10 })).toBeUndefined();
  });

  it('says a disabled sub-interface does not answer', () => {
    const off = device({
      ...router,
      ports: [
        port(1, {
          ip: '192.168.1.1',
          subnet: MASK,
          subinterfaces: [
            { vlan: 10, enabled: false, ip: '192.168.10.1', subnet: MASK, dhcpServer: { start: '192.168.10.100', end: '192.168.10.199' } },
          ],
        }),
      ],
    });
    const iface = listInterfaces(off)[1];
    const state = {
      iface,
      gateway: '192.168.10.1',
      pool: iface.kind === 'sub' ? iface.sub.dhcpServer! : { start: '', end: '' },
      leases: [],
      free: 100,
      size: 100,
    };
    expect(poolStatusText(state as never)).toContain('porta 1.10 disabilitata: non risponde');
  });
});

describe('a port forward on a VLAN', () => {
  const ports = router.ports!;
  const onTen = { id: 'f', service: 'web' as const, port: 1, vlan: 10, to: '192.168.10.10' };

  it('is fine when the sub-interface has an address', () => {
    expect(forwardProblemText(onTen, ports)).toBeUndefined();
  });

  it('is refused when the port has no sub-interface for the VLAN', () => {
    expect(forwardProblemText({ ...onTen, vlan: 99 }, ports)).toBe(
      'la porta 1 non ha la sottointerfaccia 1.99: aggiungila nella scheda «Porte»'
    );
  });

  it('is refused when the sub-interface has no address to publish', () => {
    expect(forwardProblemText({ ...onTen, vlan: 20 }, ports)).toBe(
      'la porta 1.20 non ha un indirizzo da pubblicare: dagliene uno nella scheda «Porte»'
    );
  });

  it('is refused when it points at the address of the sub-interface itself', () => {
    expect(forwardProblemText({ ...onTen, to: '192.168.10.1' }, ports)).toBe(
      "192.168.10.1 è l'indirizzo della porta 1.10 stessa"
    );
  });

  it('a forward with no VLAN is read as before, on the untagged address of the port', () => {
    expect(forwardProblemText({ ...onTen, vlan: undefined, to: '192.168.1.1' }, ports)).toContain('della porta 1 stessa');
  });
});
