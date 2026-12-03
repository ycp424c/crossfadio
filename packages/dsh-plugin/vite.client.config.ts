import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const dirname = path.dirname(fileURLToPath(import.meta.url));

function dshModuleLoaderWrapperPlugin(): Plugin {
  return {
    name: 'dsh-module-loader-wrapper',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && output.isEntry) {
          output.code = [
            "window.__ModuleLoader__.load({",
            "  id: 'dsh-plugin-crossfadio',",
            "  factory(require) {",
            "    const exports = {};",
            "    const module = { exports };",
            output.code,
            "    return module.exports;",
            "  }",
            "});"
          ].join('\n');
        }
      }
    }
  };
}

export default defineConfig({
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  esbuild: {
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment'
  },
  build: {
    outDir: path.resolve(dirname, 'dist/client'),
    emptyOutDir: true,
    sourcemap: false,
    minify: false,
    lib: {
      entry: path.resolve(dirname, 'src/client/index.ts'),
      formats: ['cjs'],
      fileName: () => 'index.js'
    },
    rollupOptions: {
      external: ['react'],
      output: {
        exports: 'named'
      }
    }
  },
  plugins: [dshModuleLoaderWrapperPlugin()]
});
