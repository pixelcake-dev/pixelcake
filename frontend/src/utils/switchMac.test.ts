/**
 * The MAC address of a switch: the series a drawing without any is given, the
 * addresses it leaves alone, and the ones a new or copied switch takes.
 */

import { describe, it, expect } from 'vitest';
import type { NetworkDevice, NetworkInterfaceCard } from '@/types';
import {
  fillSwitchMacs,
  freshSwitchMac,
  isMac,
  macDigits,
  macsInUse,
  normalizeMac,
  sameMac,
  withOwnSwitchMac,
} from './switchMac';

function device(id: string, type: string, extra: Partial<NetworkDevice> = {}): NetworkDevice {
  return { id, type, label: id, ip: '', subnet: '', gateway: '', position: { x: 0, y: 0 }, ...extra };
}

const sw = (id: string, extra: Partial<NetworkDevice> = {}) => device(id, 'Switch', extra);

function card(mac: string): NetworkInterfaceCard {
  return { id: 'nic-1', name: 'eth0', enabled: true, speed: 'auto', ip: '', subnet: '', gateway: '', mac };
}

describe('reading an address', () => {
  it('takes colons, dashes, dots, spaces or nothing between the digits, in any case', () => {
    for (const written of ['aa:bb:cc:dd:ee:ff', 'AA-BB-CC-DD-EE-FF', 'aabb.ccdd.eeff', 'AABBCCDDEEFF', ' aa bb cc dd ee ff ']) {
      expect(normalizeMac(written)).toBe('AA:BB:CC:DD:EE:FF');
      expect(isMac(written)).toBe(true);
    }
  });

  it('refuses what is not twelve hexadecimal digits', () => {
    for (const written of ['', 'AA:BB:CC:DD:EE', 'AA:BB:CC:DD:EE:FF:00', 'GG:BB:CC:DD:EE:FF', 'switch', undefined, null, 12]) {
      expect(normalizeMac(written)).toBeUndefined();
      expect(isMac(written)).toBe(false);
    }
  });

  it('compares addresses by their digits', () => {
    expect(sameMac('aa:bb:cc:dd:ee:ff', 'AA-BB-CC-DD-EE-FF')).toBe(true);
    expect(sameMac('aa:bb:cc:dd:ee:ff', 'aa:bb:cc:dd:ee:00')).toBe(false);
    // two things that are not addresses are not the same address
    expect(sameMac('x', 'x')).toBe(false);
    expect(macDigits('02:00:00:00:00:01')).toBe('020000000001');
  });

  it('lists the addresses in use by cards and by switches alike', () => {
    const used = macsInUse([
      sw('a', { mac: '02:00:00:00:00:01' }),
      device('b', 'PC', { nics: [card('aa:bb:cc:dd:ee:ff'), card('not a mac')] }),
    ]);
    expect([...used].sort()).toEqual(['020000000001', 'AABBCCDDEEFF']);
  });
});

describe('fillSwitchMacs', () => {
  it('gives the switches 02:00:00:00:00:01, :02 and so on, in the order they were drawn', () => {
    const filled = fillSwitchMacs([sw('a'), device('p', 'PC'), sw('b'), sw('c')]);

    expect(filled.map((d) => d.mac)).toEqual([
      '02:00:00:00:00:01',
      undefined,
      '02:00:00:00:00:02',
      '02:00:00:00:00:03',
    ]);
  });

  it('gives the same addresses to the same drawing, however often it is asked', () => {
    const drawing = [sw('a'), sw('b'), device('p', 'PC')];

    expect(fillSwitchMacs(drawing)).toEqual(fillSwitchMacs(drawing));
    // and to a copy of it that is not the same objects
    expect(fillSwitchMacs(structuredClone(drawing))).toEqual(fillSwitchMacs(drawing));
  });

  it('leaves out every address in use, of a card or of a switch, in any way of writing it', () => {
    const filled = fillSwitchMacs([
      sw('a'),
      sw('b', { mac: '02-00-00-00-00-02' }),
      device('p', 'PC', { nics: [card('02:00:00:00:00:01')] }),
      sw('c'),
    ]);

    expect(filled.map((d) => d.mac)).toEqual([
      '02:00:00:00:00:03',
      '02-00-00-00-00-02',
      undefined,
      '02:00:00:00:00:04',
    ]);
  });

  it('never touches an address a switch has, even a repeated one', () => {
    const drawing = [sw('a', { mac: 'aa:bb:cc:dd:ee:ff' }), sw('b', { mac: 'AA:BB:CC:DD:EE:FF' })];

    expect(fillSwitchMacs(drawing)).toBe(drawing);
  });

  it('gives a new address to a switch whose address is not one', () => {
    const [first] = fillSwitchMacs([sw('a', { mac: 'nonsense' })]);

    expect(first.mac).toBe('02:00:00:00:00:01');
  });

  it('is the same array, with the same objects, when nothing is missing', () => {
    const drawing = [sw('a', { mac: '02:00:00:00:00:09' }), device('p', 'PC'), device('r', 'Router')];

    expect(fillSwitchMacs(drawing)).toBe(drawing);
    expect(fillSwitchMacs([])).toEqual([]);
  });

  it('keeps the objects of the devices it did not change', () => {
    const router = device('r', 'Router');
    const drawing = [sw('a'), router];
    const filled = fillSwitchMacs(drawing);

    expect(filled[1]).toBe(router);
    expect(drawing[0].mac).toBeUndefined();
  });

  it('does not give an address to a device that is not a switch', () => {
    const filled = fillSwitchMacs([device('r', 'Router'), device('f', 'Firewall'), device('ap', 'AccessPoint')]);

    expect(filled.some((d) => d.mac)).toBe(false);
  });

  it('does not fail on a device that is damaged', () => {
    const damaged = [{ id: 'x' }, null, sw('a')] as unknown as NetworkDevice[];

    expect(fillSwitchMacs(damaged)[2].mac).toBe('02:00:00:00:00:01');
  });

  it('keeps the addresses of the others when a switch is deleted after the drawing was opened', () => {
    const opened = fillSwitchMacs([sw('a'), sw('b'), sw('c')]);
    const afterDelete = opened.filter((d) => d.id !== 'a');

    expect(fillSwitchMacs(afterDelete)).toBe(afterDelete);
    expect(afterDelete.map((d) => d.mac)).toEqual(['02:00:00:00:00:02', '02:00:00:00:00:03']);
  });
});

describe('freshSwitchMac and withOwnSwitchMac', () => {
  it('asks again while the address is one the board has', () => {
    const board = [sw('a', { mac: '02:00:00:00:00:01' }), device('p', 'PC', { nics: [card('02:00:00:00:00:02')] })];
    const answers = ['02:00:00:00:00:01', '02-00-00-00-00-02', '02:00:00:00:00:03'];
    let index = 0;

    expect(freshSwitchMac(board, undefined, () => answers[index++])).toBe('02:00:00:00:00:03');
  });

  it('gives a switch that comes in an address of its own', () => {
    const made = withOwnSwitchMac(sw('new'), [sw('a', { mac: '02:00:00:00:00:01' })]);

    expect(isMac(made.mac)).toBe(true);
    expect(sameMac(made.mac, '02:00:00:00:00:01')).toBe(false);
  });

  it('keeps the address a switch brings when the board does not have it, and changes it when it does', () => {
    const board = [sw('a', { mac: '02:00:00:00:00:01' })];
    const free = sw('b', { mac: '02:00:00:00:00:77' });

    expect(withOwnSwitchMac(free, board)).toBe(free);
    expect(withOwnSwitchMac(sw('c', { mac: '02:00:00:00:00:01' }), board).mac).not.toBe('02:00:00:00:00:01');
  });

  it('leaves a device that is not a switch as it is', () => {
    const pc = device('p', 'PC');

    expect(withOwnSwitchMac(pc, [])).toBe(pc);
  });
});
