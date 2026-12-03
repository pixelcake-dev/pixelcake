/**
 * The samples and the address of a switch: no sample has a literal one in its
 * source (they are given when a sample is opened, the same each time), and
 * the sample of the two sites has spanning tree set on its core switch.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { isSwitchLike } from '@/engine';
import { useNetworkStore } from '@/store/networkStore';
import { setLanguage } from '@/i18n/language';
import { createSampleTopology } from './sampleTopology';
import { createCompanySample } from './sampleCompany';
import { createPerimeterSample } from './samplePerimeter';
import { createRedundancySample } from './sampleRedundancy';
import { createMultinationalSample } from './sampleMultinational';
import { isMac } from './switchMac';

beforeEach(() => {
  setLanguage('en');
  localStorage.clear();
  useNetworkStore.getState().clearAllDevices();
});

const SAMPLES = [
  ['small office', createSampleTopology],
  ['company', createCompanySample],
  ['site', createPerimeterSample],
  ['two sites', createRedundancySample],
  ['multinational', createMultinationalSample],
] as const;

describe('the samples', () => {
  it.each(SAMPLES)('«%s» has no address written on its switches, and none has a setting of spanning tree but the two sites', (name, make) => {
    const switches = make().devices.filter(isSwitchLike);

    expect(switches.length).toBeGreaterThan(0);
    expect(switches.some((d) => d.mac !== undefined)).toBe(false);
    if (name !== 'two sites') expect(switches.some((d) => d.stp !== undefined)).toBe(false);
  });

  it.each(SAMPLES)('«%s», opened, gives every switch an address, the same on every opening', (_name, make) => {
    const open = () => {
      useNetworkStore.getState().clearAllDevices();
      useNetworkStore.getState().loadSample(make());
      return useNetworkStore.getState().devices.filter(isSwitchLike).map((d) => d.mac);
    };

    const first = open();
    expect(first.every((mac) => isMac(mac))).toBe(true);
    expect(new Set(first).size).toBe(first.length);
    expect(open()).toEqual(first);
  });

  it('the two sites sets spanning tree on SW-Core, which is the root whatever the addresses are', () => {
    const core = createRedundancySample().devices.find((d) => d.label === 'SW-Core');

    expect(core?.stp).toEqual({ enabled: true, mode: 'RSTP', priority: 4096 });
    const others = createRedundancySample().devices.filter((d) => isSwitchLike(d) && d.label !== 'SW-Core');
    expect(others.map((d) => d.stp)).toEqual([undefined, undefined, undefined]);
  });
});
