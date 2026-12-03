/**
 * Spanning tree is simulated now: no sentence of the interface says that it
 * is not, or that no port is ever blocked, and the ones that talk about the
 * path between switches say what it follows.
 */

import { describe, it, expect } from 'vitest';
import { dictionaryOf } from '@/i18n';
import { leavesOf } from '@/test/italian';

const LANGUAGES = ['it', 'en'] as const;

/** Every text of a dictionary with what a function of it says when it is called with names and numbers */
const sentences = (language: (typeof LANGUAGES)[number]) =>
  leavesOf(dictionaryOf(language)).map(leaf => `${leaf.path}: ${leaf.text}`);

const DENIAL =
  /spanning tree[^.]{0,80}(non [èe] simulat|non sono simulat|non viene simulat|not simulated|only for documentation|solo documentazione|come documentazione)|(non simulat|not simulated)[^.]{0,40}spanning tree|(nessuna porta|no port)[^.]{0,40}(bloccat|blocked)|never (blocked|blocks)|mai bloccat/i;

describe('what the interface says about spanning tree', () => {
  it.each(LANGUAGES)('does not say, in %s, that it is not simulated, or that no port is blocked', language => {
    expect(sentences(language).filter(sentence => DENIAL.test(sentence))).toEqual([]);
  });

  it('says what the path between switches follows, in the presentation and in the help', () => {
    const it = dictionaryOf('it');
    const en = dictionaryOf('en');
    expect(it.presentation.impact.shortestWay).toBe(
      'Tra gli switch la strada è quella che lo spanning tree lascia aperta; altrove il motore prende la più corta che funziona.'
    );
    expect(en.presentation.impact.shortestWay).toBe(
      'Between switches the path is the one spanning tree leaves open; elsewhere the engine takes the shortest path that works.'
    );
    expect(it.help.steps.failures.text).toContain('lo spanning tree');
    expect(en.help.steps.failures.text).toContain('spanning tree');
  });

  it('keeps no sentence of the old window', () => {
    expect('notSimulated' in dictionaryOf('it').inspector.general.stp).toBe(false);
    expect('notSimulated' in dictionaryOf('en').inspector.general.stp).toBe(false);
  });
});
