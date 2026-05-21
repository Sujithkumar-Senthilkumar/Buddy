/**
 * Vite config for building the Buddy sidebar React UI
 *
 * Input:  src/extension/sidebar/ui/index.tsx
 * Output: dist/sidebar/sidebar.js (single IIFE bundle, no chunks)
 *
 * Run:
 *   pnpm build:sidebar
 *   or: npx vite build --config vite.sidebar.config.ts
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  build: {
    outDir:          path.join(__dirname, 'dist', 'sidebar'),
    emptyOutDir:     false,
    lib: {
      entry:   path.join(__dirname, 'src', 'extension', 'sidebar', 'ui', 'index.tsx'),
      name:    'BuddySidebar',
      formats: ['iife'],
      fileName: () => 'sidebar.js',
    },
    rollupOptions: {
      // vscode is not available in the webview context; all deps are bundled
      external: [],
      output: {
        // Single self-contained file — no code-splitting
        inlineDynamicImports: true,
        globals: {},
      },
    },
    minify: true,
    sourcemap: false,
  },
  resolve: {
    alias: {
      // Point type-only imports for the extension types to the compiled types
      '../../types.js': path.join(__dirname, 'src', 'extension', 'types.ts'),
    },
  },
});
