/**
 * The MAC address of a switch: its identity in the spanning tree, where the
 * lowest wins between equal priorities (engine/stp).
 *
 * A drawing made before switches had one gets it when it is opened. The
 * addresses given then are the same for the same drawing, whoever opens it
 * and however often: `02:00:00:00:00:01`, `...:02`, and so on in the order
 * the switches were drawn, leaving out the addresses already in use on the
 * drawing. Pure: no React, no store, nothing random.
 */

import { isSwitchLike } from '@/engine';
import type { NetworkDevice } from '@/types';
import { generateMacAddress } from './ipHelpers';

/** The twelve digits of an address, whatever separates them, in capitals; undefined when it is not an address */
export function macDigits(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const digits = value.trim().replace(/[:\-.\s]/g, '');
  return /^[0-9A-Fa-f]{12}$/.test(digits) ? digits.toUpperCase() : undefined;
}

/** The address in the form the app writes (`AA:BB:CC:DD:EE:FF`); undefined when it is not one */
export function normalizeMac(value: unknown): string | undefined {
  const digits = macDigits(value);
  return digits ? digits.match(/../g)!.join(':') : undefined;
}

/** True when the value is an address, written with colons, dashes, dots or none */
export function isMac(value: unknown): boolean {
  return macDigits(value) !== undefined;
}

/** Two addresses are the same one when their digits are, case and separators aside */
export function sameMac(a: unknown, b: unknown): boolean {
  const first = macDigits(a);
  return first !== undefined && first === macDigits(b);
}

/** The addresses in use on a drawing, by their digits: cards and devices (switches) alike */
export function macsInUse(devices: readonly NetworkDevice[]): Set<string> {
  const used = new Set<string>();
  for (const device of devices) {
    const own = macDigits(device?.mac);
    if (own) used.add(own);
    for (const card of Array.isArray(device?.nics) ? device.nics : []) {
      const digits = macDigits(card?.mac);
      if (digits) used.add(digits);
    }
  }
  return used;
}

/** The nth address of the series given to a drawing's switches: 02:00:00:00:00:01 is the first */
function numbered(n: number): string {
  const octets = [24, 16, 8, 0].map((shift) => ((n >>> shift) & 0xff).toString(16).padStart(2, '0'));
  return `02:00:${octets.join(':')}`.toUpperCase();
}

/**
 * The drawing with an address on every switch that has none: the same array
 * (and the same objects) when none needs one. An address a switch has is
 * never touched, even a written-differently or repeated one.
 */
export function fillSwitchMacs(devices: NetworkDevice[]): NetworkDevice[] {
  // (what is stored may be damaged: a device without a type is nothing to give an address to)
  const needing = devices.filter(
    (device) => typeof device?.type === 'string' && isSwitchLike(device) && !isMac(device.mac)
  );
  if (needing.length === 0) return devices;

  const used = macsInUse(devices);
  let next = 1;
  const given = new Map<NetworkDevice, string>();
  for (const device of needing) {
    let mac = numbered(next++);
    while (used.has(macDigits(mac)!)) mac = numbered(next++);
    used.add(macDigits(mac)!);
    given.set(device, mac);
  }
  return devices.map((device) => (given.has(device) ? { ...device, mac: given.get(device) } : device));
}

/** An address no card and no switch of the board has, for a switch that is made or copied */
export function freshSwitchMac(
  board: readonly NetworkDevice[],
  taken?: Set<string>,
  newMac: () => string = generateMacAddress
): string {
  const used = taken ?? macsInUse(board);
  let mac = newMac();
  for (let tries = 0; used.has(macDigits(mac) ?? mac) && tries < 100; tries++) mac = newMac();
  used.add(macDigits(mac) ?? mac);
  return mac;
}

/**
 * A switch that comes onto a board (made, imported, or changed into one)
 * with an address of its own: the one it brings when no card or switch of
 * the board has it, a new one otherwise. Other devices, and a switch that
 * already has a good one, come back as they are (the same object).
 */
export function withOwnSwitchMac(device: NetworkDevice, board: readonly NetworkDevice[]): NetworkDevice {
  if (!isSwitchLike(device)) return device;
  const others = board.filter((other) => other.id !== device.id);
  if (isMac(device.mac) && !macsInUse(others).has(macDigits(device.mac)!)) return device;
  return { ...device, mac: freshSwitchMac(others) };
}
