/**
 * Every answer the engine gives on the sample networks, pinned: every
 * ordered pair of end devices, every kind of traffic, with nothing broken
 * and with a few sets of failures. The whole of each answer is counted (the
 * verdict, every leg, every hop with what the device did, the notes), so a
 * change that makes the engine faster cannot change what it says without
 * this test seeing it.
 *
 * The digests were taken before the engine learnt to work out once, for all
 * the pairs of a drawing, what does not change from pair to pair (adjacency,
 * routing tables, distances, addresses). They were taken again when the
 * recipient of a mail began to fetch it from its server, and cloud mail to
 * reach a provider beyond an Internet symbol with no address: only the
 * answers for email changed. Those of the two sites were taken again when
 * the engine began to follow spanning tree: its ring of switches is the one
 * loop of the samples, and the two PCs of the floors, which went over the
 * cable between their switches, now go through SW-Core (6 answers of the 80,
 * ping, web and download both ways; as many arrive as before). That of the
 * company with its core router down was taken again when a router that
 * cannot forward a packet began to say so to its sender: FW-Edge, whose way
 * to Router-Core is down, sends "network unreachable" back to who sent what
 * it drops (18 answers of the 528, those FW-Edge drops because Router-Core
 * is down: from the DMZ and from the remote client; as many arrive as
 * before, and every answer is otherwise the same).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { setLanguage } from '@/i18n';
import type { FlowModelType } from '@/types';
import { evaluateAllFlows, withFailures } from '@/engine';
import type { Failures } from '@/engine';
import { createCompanySample } from '@/utils/sampleCompany';
import { createSampleTopology } from '@/utils/sampleTopology';
import { createPerimeterSample } from '@/utils/samplePerimeter';
import { createRedundancySample } from '@/utils/sampleRedundancy';
import { createMultinationalSample } from '@/utils/sampleMultinational';
import type { SampleNetwork } from '@/utils/sampleNetwork';

const FLOWS: FlowModelType[] = ['ping', 'web', 'email', 'download'];

/** A short, stable number for a text (FNV-1a), carried on from one text to the next */
function digestOf(texts: Iterable<string>): string {
  let hash = 0x811c9dc5;
  for (const text of texts) {
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 10;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Every answer of a drawing with these failures: how many, how many arrive, their digest */
function answers(sample: SampleNetwork, failures: Failures | undefined) {
  const topo = withFailures({ devices: sample.devices, connections: sample.connections }, failures);
  const texts: string[] = [];
  let arrive = 0;
  for (const flow of FLOWS) {
    const table = evaluateAllFlows(topo, { flow, emailMode: sample.settings.emailMode });
    for (const [key, entry] of table) {
      if (entry.result.verdict === 'success') arrive += 1;
      texts.push(`${flow} ${key} ${JSON.stringify(entry.result)}`);
    }
  }
  return { questions: texts.length, arrive, digest: digestOf(texts) };
}

const cut = (...connections: string[]): Failures => ({ devices: [], connections });
const down = (...devices: string[]): Failures => ({ devices, connections: [] });
const nothing = () => undefined;
/** The main line of Roma, found by its ends: the cable between R-MI-WAN and R-RM */
const romeMainLine = (sample: SampleNetwork) =>
  cut(sample.connections.find((c) => c.source === 'r-mi-wan' && c.target === 'r-rm')!.id);

type Case = [
  string,
  () => SampleNetwork,
  (sample: SampleNetwork) => Failures | undefined,
  { questions: number; arrive: number; digest: string },
];

const CASES: Case[] = [
  ['the company', createCompanySample, nothing, { questions: 528, arrive: 447, digest: 'f9b8cde5' }],
  ['the company, its core router down', createCompanySample, () => down('router-core'), { questions: 528, arrive: 109, digest: '7890de50' }],
  ['the small office', createSampleTopology, nothing, { questions: 48, arrive: 48, digest: 'dbfe5a7a' }],
  ['the site', createPerimeterSample, nothing, { questions: 80, arrive: 61, digest: '79e14084' }],
  ['the two sites', createRedundancySample, nothing, { questions: 80, arrive: 60, digest: '55e3b967' }],
  ['the two sites, the main line cut', createRedundancySample, () => cut('link-principale'), { questions: 80, arrive: 60, digest: '6c2092f1' }],
  ['the multinational', createMultinationalSample, nothing, { questions: 69168, arrive: 56925, digest: '81531da9' }],
  ['the multinational, the main line of Roma cut', createMultinationalSample, romeMainLine, { questions: 69168, arrive: 56925, digest: '14998155' }],
];

beforeAll(() => setLanguage('it'));

describe('every answer of the engine on the samples', () => {
  it.each(CASES)('%s', (_, create, failuresOf, expected) => {
    const sample = create();
    expect(answers(sample, failuresOf(sample))).toEqual(expected);
  }, 600_000);
});
