/**
 * Parser tests for spanning tree: `show spanning-tree` and
 * `spanning-tree on|off|priority`, with their short forms.
 */

import { describe, it, expect } from 'vitest';
import { parse } from './parser';
import type { Command } from './types';

const suggestion = (input: string) => {
  const command = parse(input);
  expect(command.kind).toBe('unknown');
  return (command as Extract<Command, { kind: 'unknown' }>).suggestion ?? '';
};

describe('parse — show spanning-tree', () => {
  it('takes no device, or one', () => {
    expect(parse('show spanning-tree')).toEqual({ kind: 'show', what: 'spanning-tree' });
    expect(parse('show spanning-tree SW-Core')).toEqual({ kind: 'show', what: 'spanning-tree', device: 'SW-Core' });
    expect(parse('show spanning-tree on SW-Floor-2')).toEqual({
      kind: 'show',
      what: 'spanning-tree',
      device: 'SW-Floor-2',
    });
    expect(parse('show spanning-tree of Core Switch HQ')).toEqual({
      kind: 'show',
      what: 'spanning-tree',
      device: 'Core Switch HQ',
    });
  });

  it('is also written show stp, and show spanning tree in two words', () => {
    expect(parse('show stp')).toEqual({ kind: 'show', what: 'spanning-tree' });
    expect(parse('SHOW STP of SW-Core')).toEqual({ kind: 'show', what: 'spanning-tree', device: 'SW-Core' });
    expect(parse('show spanning tree')).toEqual({ kind: 'show', what: 'spanning-tree' });
    expect(parse('show spanning tree on SW-Core')).toEqual({
      kind: 'show',
      what: 'spanning-tree',
      device: 'SW-Core',
    });
    expect(parse('sh stp SW-Core')).toEqual({ kind: 'show', what: 'spanning-tree', device: 'SW-Core' });
    expect(parse('ls stp')).toEqual({ kind: 'show', what: 'spanning-tree' });
  });

  it('is suggested for a near miss, and for the first word of it alone', () => {
    expect(suggestion('show spaning-tree')).toBe('did you mean "show spanning-tree"?');
    expect(suggestion('show spanningtree')).toBe('did you mean "show spanning-tree"?');
    expect(suggestion('show spanning')).toBe('did you mean "show spanning-tree"?');
    expect(suggestion('show spanning SW-Core')).toBe('did you mean "show spanning-tree"?');
  });

  it('is in the list of what show takes', () => {
    expect(suggestion('show')).toMatch(/\| failures \| spanning-tree$/);
  });
});

describe('parse — spanning-tree on | off', () => {
  it('turns it on or off on a switch, with or without the second on', () => {
    expect(parse('spanning-tree off on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: false },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree off SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: false },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree on on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: true },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: true },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree ON of Core Switch HQ')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: true },
      device: 'Core Switch HQ',
    });
  });

  it('takes no device inside a `use` context', () => {
    expect(parse('spanning-tree off')).toEqual({ kind: 'stp-set', setting: { what: 'enabled', on: false } });
    expect(parse('spanning-tree on')).toEqual({ kind: 'stp-set', setting: { what: 'enabled', on: true } });
  });

  it('is also written stp, and spanning tree in two words', () => {
    expect(parse('stp off on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: false },
      device: 'SW-Core',
    });
    expect(parse('spanning tree off SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: false },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree disable SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: false },
      device: 'SW-Core',
    });
    expect(parse('stp enable SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'enabled', on: true },
      device: 'SW-Core',
    });
  });
});

describe('parse — spanning-tree priority', () => {
  it('takes a number, and a switch', () => {
    expect(parse('spanning-tree priority 4096 on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'priority', value: 4096 },
      device: 'SW-Core',
    });
    expect(parse('stp priority 0 SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'priority', value: 0 },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree priority 61440')).toEqual({
      kind: 'stp-set',
      setting: { what: 'priority', value: 61440 },
    });
  });

  it('leaves it to the executor to say whether a number is a priority', () => {
    expect(parse('spanning-tree priority 5000 on SW-Core')).toEqual({
      kind: 'stp-set',
      setting: { what: 'priority', value: 5000 },
      device: 'SW-Core',
    });
    expect(parse('spanning-tree priority 99999 on SW-Core')).toMatchObject({ kind: 'stp-set' });
  });

  it('refuses what is no number', () => {
    expect(suggestion('spanning-tree priority high on SW-Core')).toContain('a priority is a number, got "high"');
    expect(suggestion('spanning-tree priority -4096 on SW-Core')).toContain('got "-4096"');
    expect(suggestion('spanning-tree priority 40.5 on SW-Core')).toContain('got "40.5"');
    expect(suggestion('spanning-tree priority')).toContain('try: spanning-tree priority');
  });
});

describe('parse — spanning-tree, wrong words', () => {
  it('says what it takes when there is no setting at all', () => {
    expect(suggestion('spanning-tree')).toContain('try: spanning-tree on|off [on] <switch>');
    expect(suggestion('stp')).toContain('spanning-tree priority');
  });

  it('suggests the closest setting', () => {
    expect(suggestion('spanning-tree pririty 4096 on SW-Core')).toContain('did you mean "spanning-tree priority"?');
    expect(suggestion('spanning-tree of SW-Core')).toContain('did you mean "spanning-tree on"?');
    expect(suggestion('spanning-tree banana')).toContain('try: spanning-tree on|off [on] <switch>');
  });

  it('suggests the verb for a near miss', () => {
    expect(suggestion('spaning-tree off SW-Core')).toBe('spanning-tree');
    expect(suggestion('stpp off SW-Core')).toBe('stp');
    expect(suggestion('spanning')).toBe('did you mean "spanning-tree"?');
    expect(suggestion('spanning tre off SW-Core')).toBe('did you mean "spanning-tree"?');
  });
});
