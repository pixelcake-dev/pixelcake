/**
 * The address of a switch on the board: a drawing made before switches had
 * one gets it when it is opened (from the browser's storage, a sample, a
 * canvas switch or a loaded drawing) without counting as an edit or as a step
 * of undo; a new, pasted or imported switch takes one that is free.
 *
 * Isolation: the store is a module singleton that reads localStorage when it
 * is created, so each test re-imports it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import type { CanvasData, NetworkConnection, NetworkDevice, NetworkInterfaceCard } from '@/types';
import { isMac, macDigits } from '@/utils/switchMac';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

type NewDevice = Omit<NetworkDevice, 'id'>;

function card(mac?: string): NetworkInterfaceCard {
  return { id: 'nic-1', name: 'eth0', enabled: true, speed: 'auto', ip: '192.168.1.10', subnet: '255.255.255.0', gateway: '', ...(mac ? { mac } : {}) };
}

function makeSwitch(label: string, overrides: Partial<NewDevice> = {}): NewDevice {
  return {
    type: 'Switch',
    label,
    ip: '192.168.1.2',
    subnet: '255.255.255.0',
    gateway: '192.168.1.1',
    position: { x: 0, y: 0 },
    portCount: 4,
    ports: [1, 2, 3, 4].map((id) => ({ id, enabled: true })),
    ...overrides,
  };
}

function makePc(label: string, mac?: string): NewDevice {
  return {
    type: 'PC',
    label,
    ip: '192.168.1.10',
    subnet: '255.255.255.0',
    gateway: '192.168.1.1',
    position: { x: 0, y: 0 },
    nics: [card(mac)],
  };
}

const withId = (id: string, device: NewDevice): NetworkDevice => ({ ...device, id });

/** A drawing as 0.9.4 saved it: three switches and a card, no address on any switch */
const oldDevices = (): NetworkDevice[] => [
  withId('dev-0', makeSwitch('SW-1')),
  withId('dev-1', makePc('PC-1', '02:00:00:00:00:01')),
  withId('dev-2', makeSwitch('SW-2')),
  withId('dev-3', makeSwitch('SW-3')),
];
const oldConnections: NetworkConnection[] = [
  { id: 'conn-0', source: 'dev-1', target: 'dev-0' },
  { id: 'conn-1', source: 'dev-0', target: 'dev-2' },
];

const oldCanvas = (): CanvasData => ({
  devices: oldDevices(),
  connections: oldConnections,
  viewport: { x: 0, y: 0, zoom: 1 },
  deviceCounter: 4,
  connectionCounter: 2,
});

async function freshStores() {
  vi.resetModules();
  const { toast } = await import('sonner');
  const { useNetworkStore } = await import('./networkStore');
  const history = await import('./historyStore');
  return {
    store: useNetworkStore,
    history: history.useHistoryStore,
    toasts: [toast.success, toast.error, toast.warning, toast.info] as Mock[],
  };
}

const macsOf = (devices: NetworkDevice[]) =>
  devices.filter((d) => d.type === 'Switch').map((d) => d.mac);

/** The step of history that is taken at the end of the task that made the change */
const settle = () => vi.advanceTimersByTimeAsync(10_000);

describe('the address of a switch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  describe('a drawing saved by 0.9.4, opened', () => {
    const persisted = () =>
      JSON.stringify({
        state: {
          devices: oldDevices(),
          connections: oldConnections,
          viewport: { x: 0, y: 0, zoom: 1 },
          deviceCounter: 4,
          connectionCounter: 2,
          hasUnsavedChanges: false,
        },
        version: 0,
      });

    it('rehydrating from the browser gives each switch an address, takes no card address, is no edit and is not written back', async () => {
      const raw = persisted();
      localStorage.setItem('pixelcake-network-v2', raw);

      const { store, toasts } = await freshStores();

      // (the card keeps 02:00:00:00:00:01: the first free address is the second)
      expect(macsOf(store.getState().devices)).toEqual([
        '02:00:00:00:00:02',
        '02:00:00:00:00:03',
        '02:00:00:00:00:04',
      ]);
      expect(store.getState().devices[1].nics?.[0].mac).toBe('02:00:00:00:00:01');
      expect(store.getState().hasUnsavedChanges).toBe(false);

      await settle();
      expect(store.getState().hasUnsavedChanges).toBe(false);
      for (const toast of toasts) expect(toast).not.toHaveBeenCalled();
      expect(localStorage.getItem('pixelcake-network-v2')).toBe(raw);
    });

    it('a second opening of the same storage gives the same addresses', async () => {
      localStorage.setItem('pixelcake-network-v2', persisted());
      const first = macsOf((await freshStores()).store.getState().devices);
      const second = macsOf((await freshStores()).store.getState().devices);

      expect(second).toEqual(first);
    });

    it('rehydrating keeps the addresses a drawing already has, and deleting a switch afterwards keeps the others', async () => {
      localStorage.setItem('pixelcake-network-v2', persisted());
      const { store } = await freshStores();
      const before = store.getState().devices;

      store.getState().removeDevice('dev-0');

      expect(store.getState().devices.map((d) => d.mac)).toEqual(before.slice(1).map((d) => d.mac));
      expect(macsOf(store.getState().devices)).toEqual(['02:00:00:00:00:03', '02:00:00:00:00:04']);
    });

    it('replaceCanvas (a canvas switch, a file opened) gives the addresses without an edit or a step of undo', async () => {
      const { store, history, toasts } = await freshStores();

      store.getState().replaceCanvas('canvas-1', oldCanvas());
      await settle();

      expect(macsOf(store.getState().devices)).toEqual([
        '02:00:00:00:00:02',
        '02:00:00:00:00:03',
        '02:00:00:00:00:04',
      ]);
      expect(store.getState().hasUnsavedChanges).toBe(false);
      expect(history.getState().canUndo).toBe(false);
      for (const toast of toasts) expect(toast).not.toHaveBeenCalled();
    });

    it('opening the same canvas twice gives the same addresses', async () => {
      const { store } = await freshStores();

      store.getState().replaceCanvas('canvas-1', oldCanvas());
      const first = macsOf(store.getState().devices);
      store.getState().replaceCanvas('canvas-1', oldCanvas());

      expect(macsOf(store.getState().devices)).toEqual(first);
    });

    it('loadTopology (a sample, a drawing imported in place of the board) gives the addresses', async () => {
      const { store } = await freshStores();

      store.getState().loadTopology(oldDevices(), oldConnections);

      expect(macsOf(store.getState().devices)).toEqual([
        '02:00:00:00:00:02',
        '02:00:00:00:00:03',
        '02:00:00:00:00:04',
      ]);
    });

    it('an address already on a switch is not changed by any of these', async () => {
      const { store } = await freshStores();
      const devices = oldDevices();
      devices[0] = { ...devices[0], mac: 'AA:BB:CC:00:00:01' };

      store.getState().replaceCanvas('canvas-1', { ...oldCanvas(), devices });

      expect(store.getState().devices[0].mac).toBe('AA:BB:CC:00:00:01');
    });
  });

  describe('a project kept in the browser by 0.9.4', () => {
    it('gives the switches of every canvas their address, the same on every opening, and is no edit', async () => {
      const canvas = (id: string) => ({ ...oldCanvas(), id, name: id });
      const raw = JSON.stringify({
        state: { name: 'Lab', description: '', canvases: [canvas('canvas-1'), canvas('canvas-2')], activeCanvasId: 'canvas-1' },
        version: 0,
      });
      localStorage.setItem('pixelcake-project-v1', raw);
      const open = async () => {
        vi.resetModules();
        const { useProjectStore } = await import('./projectStore');
        const { useNetworkStore } = await import('./networkStore');
        return { project: useProjectStore.getState(), network: useNetworkStore.getState() };
      };

      const { project, network } = await open();

      expect(project.canvases.map((c) => macsOf(c.devices))).toEqual([
        ['02:00:00:00:00:02', '02:00:00:00:00:03', '02:00:00:00:00:04'],
        ['02:00:00:00:00:02', '02:00:00:00:00:03', '02:00:00:00:00:04'],
      ]);
      expect(network.hasUnsavedChanges).toBe(false);
      expect((await open()).project.canvases.map((c) => macsOf(c.devices))).toEqual(
        project.canvases.map((c) => macsOf(c.devices))
      );
    });
  });

  describe('a switch that is added', () => {
    it('has an address of its own, as a card has', async () => {
      const { store } = await freshStores();

      const id = store.getState().addDevice(makeSwitch('SW-1'));

      expect(isMac(store.getState().getDevice(id)?.mac)).toBe(true);
    });

    it('does not get the address of another switch or of a card of the board', async () => {
      const { store } = await freshStores();
      store.getState().addDevice(makeSwitch('SW-1', { mac: '02:00:00:00:00:01' }));
      store.getState().addDevice(makePc('PC-1', '02:00:00:00:00:02'));

      const clash = store.getState().addDevice(makeSwitch('SW-2', { mac: '02-00-00-00-00-01' }));
      const clashWithCard = store.getState().addDevice(makeSwitch('SW-3', { mac: '02:00:00:00:00:02' }));
      const brought = store.getState().addDevice(makeSwitch('SW-4', { mac: '02:00:00:00:00:77' }));

      const all = store.getState().devices;
      const macs = (id: string) => all.find((d) => d.id === id)?.mac;
      expect(macDigits(macs(clash))).not.toBe('020000000001');
      expect(macDigits(macs(clashWithCard))).not.toBe('020000000002');
      // an address that is free is kept as it comes
      expect(macs(brought)).toBe('02:00:00:00:00:77');
      expect(new Set(all.map((d) => macDigits(d.mac ?? d.nics?.[0]?.mac))).size).toBe(all.length);
    });

    it('is not given one when it is not a switch', async () => {
      const { store } = await freshStores();

      const id = store.getState().addDevice({ ...makePc('PC-1'), type: 'Router' });

      expect(store.getState().getDevice(id)?.mac).toBeUndefined();
    });

    it('a device made into a switch gets one, and one that stops being a switch keeps its own', async () => {
      const { store } = await freshStores();
      const id = store.getState().addDevice(makePc('Box'));
      expect(store.getState().getDevice(id)?.mac).toBeUndefined();

      store.getState().updateDevice(id, { type: 'Switch' });
      const given = store.getState().getDevice(id)?.mac;
      expect(isMac(given)).toBe(true);

      store.getState().updateDevice(id, { type: 'Router' });
      expect(store.getState().getDevice(id)?.mac).toBe(given);
      store.getState().updateDevice(id, { type: 'Switch' });
      expect(store.getState().getDevice(id)?.mac).toBe(given);
    });

    it('an edit that is not about the address leaves it alone', async () => {
      const { store } = await freshStores();
      const id = store.getState().addDevice(makeSwitch('SW-1'));
      const given = store.getState().getDevice(id)?.mac;

      store.getState().updateDevice(id, { label: 'SW-Renamed' });

      expect(store.getState().getDevice(id)?.mac).toBe(given);
    });
  });
});
