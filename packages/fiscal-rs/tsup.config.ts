import { defineConfig } from 'tsup';

export default defineConfig({
  // Separate entries keep the PFR provider (it holds the API key) and the Node-only mock out of the
  // browser-safe root bundle.
  entry: {
    index: 'src/index.ts',
    'pfr/index': 'src/pfr/index.ts',
    'mock/index': 'src/mock/index.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
});
