import { defineConfig } from 'tsup';

export default defineConfig({
  // Separate entries keep `node:crypto` and `node:assert` out of the browser-safe ./pairing and ./steps bundles.
  entry: {
    index: 'src/index.ts',
    'pairing/index': 'src/pairing/index.ts',
    'pairing/node': 'src/pairing/node.ts',
    'pairing/conformance': 'src/pairing/conformance.ts',
    'steps/index': 'src/steps/index.ts',
    'steps/conformance': 'src/steps/conformance.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
});
