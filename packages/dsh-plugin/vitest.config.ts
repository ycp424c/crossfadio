import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@crossfadio\/core\/(.*)\.js$/, replacement: `${path.resolve(__dirname, '../core/src')}/$1` },
      { find: /^@crossfadio\/core\/(.*)$/, replacement: `${path.resolve(__dirname, '../core/src')}/$1` }
    ]
  },
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    environment: 'node'
  }
});
