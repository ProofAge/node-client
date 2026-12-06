import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['cjs', 'esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    splitting: false,
    treeshake: true,
    // ESM-only, so the CommonJS build cannot require() it: ship it inside dist instead.
    noExternal: ['@noble/hashes'],
    // Keep `node:` specifiers as written (tsup strips the prefix by default).
    removeNodeProtocol: false,
  },
  {
    entry: ['src/cli.ts'],
    format: ['esm'],
    sourcemap: false,
    clean: false,
    banner: { js: '#!/usr/bin/env node' },
  },
]);
