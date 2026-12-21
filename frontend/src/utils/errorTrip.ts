/**
 * The animation of a flow that fails and gets an ICMP error back: the packet
 * goes as far as it goes, then the error goes from the router that sent it
 * back towards the sender. The two are one run on the canvas; `icmpFrom` tells
 * where the error starts, so that it is drawn with the look of a failure.
 *
 * Pure: no React, no stores.
 */

import { icmpAnimation } from '@/engine';
import type { FlowResult } from '@/engine';

export interface FlowAnimation {
  /** Device ids the packet goes through: the flow's own way, then the way of the error */
  path: string[];
  /** `links[i]` is the cable between `path[i]` and `path[i + 1]` ('' where it is not known) */
  links: string[];
  /**
   * Index in `path` of the router the error starts from; null when the flow
   * has no error. A stretch from this index on belongs to the error.
   */
  icmpFrom: number | null;
}

/**
 * Where the error of a flow starts in its animation: the position of the
 * router that sends it. It is the last device of the flow's own way when the
 * flow stopped there, else the one after. Null when the flow has no error.
 */
export function icmpStart(flow: FlowResult): number | null {
  const first = flow.icmp?.trace.hops[0]?.deviceId;
  if (first === undefined || flow.animationPath.length === 0) return null;
  const last = flow.animationPath.length - 1;
  return flow.animationPath[last] === first ? last : last + 1;
}

/**
 * What the board animates for a flow: its own way, and after it the way of
 * the ICMP error when there is one. When the error starts on the device the
 * flow stopped on, the two share it; when it starts elsewhere (the packet
 * went on past the router before it failed), the error starts a new stretch.
 */
export function flowAnimation(flow: FlowResult): FlowAnimation {
  const own = { path: flow.animationPath, links: flow.animationLinks, icmpFrom: null };
  const error = icmpAnimation(flow);
  if (error.path.length < 2 || flow.animationPath.length === 0) return own;

  const start = icmpStart(flow);
  // (the links of the flow are one fewer than its devices: pad them, so that the error's own line up)
  const links = [...flow.animationLinks];
  while (links.length < flow.animationPath.length - 1) links.push('');
  if (start === flow.animationPath.length - 1) {
    return {
      path: [...flow.animationPath, ...error.path.slice(1)],
      links: [...links, ...error.links],
      icmpFrom: start,
    };
  }
  return {
    path: [...flow.animationPath, ...error.path],
    // ('' between: the error starts on the router, there is no cable from where the flow stopped)
    links: [...links, '', ...error.links],
    icmpFrom: start,
  };
}
