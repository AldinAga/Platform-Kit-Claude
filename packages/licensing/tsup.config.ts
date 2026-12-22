import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', contract: 'src/contract.ts', adapter: 'src/adapter.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
});
