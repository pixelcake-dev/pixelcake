/**
 * Spanning tree is simulated, from 0.7: neither the specification of the
 * language nor the terminal pages of the documentation may go on saying that
 * it is not.
 */

import { describe, it, expect } from 'vitest';
import languageSpec from '../../../docs/terminal-commands.md?raw';

const pages = import.meta.glob<string>('../../../documentation/{en,it}/terminal/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** A sentence that says it is not simulated, in either language */
const NOT_SIMULATED =
  /(spanning tree|STP)[^.\n]*(not simulated|non (?:è|sono) simulat)|(not simulated|non simulat[oi])[^.\n]*(spanning tree|STP)/i;

describe('spanning tree in the documentation of the terminal', () => {
  it('has pages in both languages to look at', () => {
    const names = Object.keys(pages);
    expect(names.filter((name) => name.includes('/en/terminal/')).length).toBeGreaterThan(8);
    expect(names.filter((name) => name.includes('/it/terminal/')).length).toBeGreaterThan(8);
  });

  it('never says in a terminal page that it is not simulated', () => {
    const saying = Object.entries(pages)
      .filter(([, text]) => NOT_SIMULATED.test(text))
      .map(([name]) => name);
    expect(saying).toEqual([]);
  });

  it('is described in the pages of both languages: the command, the setting, the priority', () => {
    for (const lang of ['en', 'it']) {
      const text = Object.entries(pages)
        .filter(([name]) => name.includes(`/${lang}/terminal/`))
        .map(([, page]) => page)
        .join('\n');
      expect(text, lang).toContain('show spanning-tree');
      expect(text, lang).toContain('spanning-tree priority');
      expect(text, lang).toContain('spanning-tree off');
      expect(text, lang).toContain('broadcast storm');
    }
  });

  it('is not in the "Not simulated" section of the specification, and is in the 0.7 note', () => {
    expect(languageSpec).toMatch(/\*\*New in v0\.7:\*\* spanning tree\./);
    const section = languageSpec.split('## Not simulated')[1].split('## Language roadmap')[0];
    expect(section).not.toMatch(/ARP and MAC tables, spanning tree/);
    expect(section).toContain('Of spanning tree:');
    expect(languageSpec).not.toMatch(/no port is blocked\)/);
  });
});
