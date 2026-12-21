/**
 * Network Engine — Frames and VLANs across a bridge
 *
 * What a bridge does with the VLAN of a frame, on the way in and on the way
 * out of it. The delivery of a frame (see ./l2) and the broadcast storm of a
 * loop nobody breaks (see ./storms) follow the same rules: these.
 *
 * Pure and deterministic: no React, no Zustand, no side effects.
 */

import type { NetworkDevice } from '@/types';
import { interfacePhrase } from './interfaces';
import type { DeviceInterface } from './interfaces';
import { DEFAULT_VLAN, describePortVlan, isVlanAware, portVlanMode, trunkCarries } from './vlan';

/** A frame travelling on a cable */
export interface Frame {
  /** VLAN tag put on by a trunk port; undefined = untagged */
  tag?: number;
  /** Set once the frame left a VLAN-aware switch untagged: the VLAN it was in */
  accessVlan?: number;
  /** "port 3 on SW-1 is an access port in VLAN 20", for messages */
  accessPort?: string;
  /** "port 8 on SW-1": the trunk port that put the tag on */
  taggedBy?: string;
  /**
   * "port 24 on SW-1": the trunk port it left untagged by, as its native VLAN
   * (`accessVlan`), to tell when the trunk at the other end has another one
   */
  nativeFrom?: string;
  /** True once a VLAN-aware switch handled the frame */
  crossedAware: boolean;
}

/** A frame inside a device */
export interface FrameAt {
  device: NetworkDevice;
  /** VLAN the frame is in while inside a VLAN-aware switch */
  vlan?: number;
  /** Frame as it arrived */
  frame: Frame;
}

/** `port 3 on SW-1` / `interface eth0 on PC-1` */
export function interfaceOn(iface: DeviceInterface, device: NetworkDevice): string {
  return `${interfacePhrase(iface)} on ${device.label}`;
}

/**
 * The frame as it leaves `node`'s device through `near`, or the reason it
 * does not. Only a VLAN-aware switch changes or stops a frame on the way out.
 */
export function leave(node: FrameAt, near: DeviceInterface | undefined): { frame: Frame } | { reason: string } {
  if (node.vlan === undefined) return { frame: node.frame };
  // Way out not attached to a port: the port rule cannot be applied
  if (near?.kind !== 'port') return { frame: { crossedAware: true } };

  const mode = portVlanMode(near.port);
  const port = interfaceOn(near, node.device);
  if (mode.kind === 'access') {
    if (mode.vlan !== node.vlan) {
      return { reason: `VLAN ${node.vlan} does not leave through ${port}: it is ${describePortVlan(mode)}` };
    }
    return {
      frame: {
        crossedAware: true,
        accessVlan: mode.vlan,
        accessPort: `${port} is ${describePortVlan(mode)}`,
      },
    };
  }
  if (!trunkCarries(mode, node.vlan)) {
    return { reason: `VLAN ${node.vlan} does not leave through ${port}: it is ${describePortVlan(mode)}` };
  }
  // The native VLAN travels untagged on a trunk
  return node.vlan === mode.native
    ? {
        frame: {
          crossedAware: true,
          accessVlan: mode.native,
          accessPort: `${port} is ${describePortVlan(mode)}`,
          nativeFrom: port,
        },
      }
    : { frame: { crossedAware: true, tag: node.vlan, taggedBy: port } };
}

/**
 * A frame entering a bridge through `far`: the VLANs it may be in inside the
 * bridge (one entry, or several when a directly attached device declares
 * more than one), or the reason the bridge drops it. `undefined` in the list
 * means "no VLAN handling": the bridge is not VLAN-aware.
 */
export function enterBridge(
  bridge: NetworkDevice,
  far: DeviceInterface | undefined,
  frame: Frame,
  previous: NetworkDevice,
  /** VLANs declared by the device at the other end of the cable, when it is the sender */
  attachedVlans: number[],
  /** VLANs declared by the sender, valid until a VLAN-aware switch takes over */
  senderVlans: number[]
): { vlans: Array<number | undefined>; notes: string[] } | { reason: string } {
  const defined = bridge.vlan ?? [];

  if (!isVlanAware(bridge)) {
    if (defined.length === 0) return { vlans: [undefined], notes: [] };
    const traffic =
      frame.tag !== undefined ? [frame.tag] : frame.crossedAware ? [] : senderVlans;
    if (traffic.length === 0) {
      return { vlans: [undefined], notes: [`untagged traffic through ${bridge.label}`] };
    }
    if (!traffic.some(vlan => defined.includes(vlan))) {
      return {
        reason:
          `VLAN mismatch on ${bridge.label}: traffic VLANs [${traffic.join(',')}] ` +
          `not allowed (device carries [${defined.join(',')}])`,
      };
    }
    return { vlans: [undefined], notes: [] };
  }

  let vlans: number[];
  const notes: string[] = [];
  if (far?.kind !== 'port') {
    // Way in not attached to a port: the port rule cannot be applied
    vlans = [frame.tag ?? DEFAULT_VLAN];
  } else {
    const mode = portVlanMode(far.port);
    const port = interfaceOn(far, bridge);
    if (mode.kind === 'access') {
      if (frame.tag !== undefined && frame.tag !== mode.vlan) {
        return { reason: `${port} is ${describePortVlan(mode)}: it drops traffic tagged VLAN ${frame.tag}` };
      }
      if (attachedVlans.length > 0 && !attachedVlans.includes(mode.vlan)) {
        return {
          reason:
            `VLAN mismatch: ${previous.label} is in VLAN [${attachedVlans.join(',')}] ` +
            `but ${port} is ${describePortVlan(mode)}`,
        };
      }
      vlans = [mode.vlan];
    } else if (frame.tag !== undefined) {
      if (!trunkCarries(mode, frame.tag)) {
        return { reason: `${port} is ${describePortVlan(mode)}: VLAN ${frame.tag} is not carried` };
      }
      vlans = [frame.tag];
    } else if (attachedVlans.length > 0) {
      vlans = attachedVlans.filter(vlan => trunkCarries(mode, vlan));
      if (vlans.length === 0) {
        return {
          reason:
            `VLAN mismatch: ${previous.label} is in VLAN [${attachedVlans.join(',')}] ` +
            `but ${port} is ${describePortVlan(mode)}`,
        };
      }
    } else {
      // Untagged on a trunk: the native VLAN
      if (!trunkCarries(mode, mode.native)) {
        return {
          reason: `${port} is ${describePortVlan(mode)}: untagged traffic from ${previous.label} is not carried`,
        };
      }
      vlans = [mode.native];
      if (frame.nativeFrom !== undefined && frame.accessVlan !== undefined && frame.accessVlan !== mode.native) {
        notes.push(
          `native VLAN mismatch between ${frame.nativeFrom} (VLAN ${frame.accessVlan}) and ` +
            `${port} (VLAN ${mode.native}): untagged frames change VLAN`
        );
      }
    }
  }

  if (defined.length > 0) {
    const known = vlans.filter(vlan => vlan === DEFAULT_VLAN || defined.includes(vlan));
    if (known.length === 0) {
      return {
        reason: `VLAN ${vlans.join(',')} is not defined on ${bridge.label} (it carries [${defined.join(',')}])`,
      };
    }
    vlans = known;
  }
  return { vlans, notes };
}
