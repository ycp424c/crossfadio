import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      { find: '@shared', replacement: path.resolve(__dirname, 'packages/core/src/shared') },
      { find: '@renderer/audio', replacement: path.resolve(__dirname, 'packages/core/src/audio') },
      { find: '@renderer', replacement: path.resolve(__dirname, 'src/renderer') },
      { find: /^@crossfadio\/core\/(.*)\.js$/, replacement: `${path.resolve(__dirname, 'packages/core/src')}/$1` },
      { find: /^@crossfadio\/core\/(.*)$/, replacement: `${path.resolve(__dirname, 'packages/core/src')}/$1` }
    ]
  },
  test: {
    include: ['tests/unit/**/*.spec.ts'],
    environment: 'node'
  }
});
