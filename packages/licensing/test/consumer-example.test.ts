import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { registerClockContract } from './consumer-example.js';

// The example a consumer copies from README.md runs here as a real contract test.
registerClockContract({ describe, it });

describe('README example', () => {
  const marker = '// --- example ---\n';
  const source = readFileSync(new URL('./consumer-example.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('is the code that runs above, verbatim', () => {
    const example = source.slice(source.indexOf(marker) + marker.length).trim();
    expect(source).toContain(marker);
    expect(readme).toContain('```ts\n' + example + '\n```');
  });
});
