import { defineConfig } from 'tsup';

export default defineConfig({
  // Separate entries keep `node:crypto` out of the browser-safe ./pairing bundle.
  entry: {
    index: 'src/index.ts',
    'pairing/index': 'src/pairing/index.ts',
    'pairing/node': 'src/pairing/node.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
});
