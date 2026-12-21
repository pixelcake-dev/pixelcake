import { describe, it, expect } from 'vitest';
import { parse } from './parser';

describe('parse — traceroute', () => {
  it('is a command of its own, with the arguments of ping', () => {
    expect(parse('traceroute Server-1 from PC-3')).toEqual({ kind: 'traceroute', target: 'Server-1', from: 'PC-3' });
    expect(parse('tracert 10.0.0.1')).toEqual({ kind: 'traceroute', target: '10.0.0.1' });
  });

  it('says its usage when it has no target', () => {
    expect(parse('traceroute')).toEqual({
      kind: 'unknown',
      input: 'traceroute',
      suggestion: 'try: traceroute <target> [from <device>]',
    });
  });

  it('trace is still trace, with its `as`', () => {
    expect(parse('trace Web as web')).toEqual({ kind: 'trace', target: 'Web', service: 'web' });
  });
});

describe('parse — sub-interfaces', () => {
  it('takes the settings of a port under the name of a sub-interface', () => {
    expect(parse('interface 1.10 ip 192.168.10.1/24 on R-1')).toEqual({
      kind: 'interface-set',
      iface: '1.10',
      setting: { what: 'ip', address: '192.168.10.1', prefix: 24 },
      device: 'R-1',
    });
    expect(parse('interface 1.10 down on R-1')).toEqual({
      kind: 'interface-set',
      iface: '1.10',
      setting: { what: 'state', up: false },
      device: 'R-1',
    });
    expect(parse('interface 1.10 pool 192.168.10.100 to 192.168.10.150 on R-1')).toMatchObject({
      iface: '1.10',
      setting: { what: 'pool' },
    });
  });

  it('adds and removes one', () => {
    expect(parse('add interface 1.10 on R-1')).toEqual({ kind: 'subinterface-add', iface: '1.10', device: 'R-1' });
    expect(parse('add interface 1.10 to R-1')).toEqual({ kind: 'subinterface-add', iface: '1.10', device: 'R-1' });
    expect(parse('remove interface 1.10 from R-1')).toEqual({ kind: 'subinterface-remove', iface: '1.10', device: 'R-1' });
    expect(parse('delete interface 1.10')).toEqual({ kind: 'subinterface-remove', iface: '1.10' });
  });

  it('refuses what is not <port>.<vlan>, and a VLAN that is not one', () => {
    for (const text of ['add interface 1', 'add interface eth0 on PC', 'remove interface 1.10.3', 'add interface']) {
      expect(parse(text).kind, text).toBe('unknown');
    }
    expect(parse('add interface 1.5000 on R-1')).toMatchObject({
      kind: 'unknown',
      suggestion: expect.stringContaining('VLAN id must be a number from 1 to 4094, got "5000"'),
    });
  });

  it('forwards from a sub-interface', () => {
    expect(parse('add forward web from interface 1.30 to Server-1 on R-1')).toEqual({
      kind: 'forward-add',
      service: 'web',
      iface: '1.30',
      to: 'Server-1',
      device: 'R-1',
    });
    expect(parse('add forward web from interface x.3 to Server-1').kind).toBe('unknown');
  });
});

describe('parse — native VLAN', () => {
  it('takes a VLAN, or none', () => {
    expect(parse('interface 24 native 99 on SW-1')).toEqual({
      kind: 'interface-set',
      iface: '24',
      setting: { what: 'native', vlan: 99 },
      device: 'SW-1',
    });
    expect(parse('interface 24 native none on SW-1')).toMatchObject({ setting: { what: 'native', vlan: null } });
  });

  it('refuses a VLAN that is not one, and a missing one', () => {
    expect(parse('interface 24 native 5000 on SW-1')).toMatchObject({ kind: 'unknown' });
    expect(parse('interface 24 native')).toMatchObject({ kind: 'unknown', suggestion: expect.stringContaining('native <vlan>') });
  });
});
