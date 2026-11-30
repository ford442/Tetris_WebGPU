import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('agent documentation stays a pointer to the architecture guide', () => {
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    it(`${file} remains concise and links to docs/ARCHITECTURE.md`, () => {
      const contents = readFileSync(file, 'utf8');
      expect(contents).toContain('docs/ARCHITECTURE.md');
      expect(contents.split('\n').length).toBeLessThanOrEqual(40);
    });
  }
});
