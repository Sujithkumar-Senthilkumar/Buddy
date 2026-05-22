import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    extension:      'src/extension/extension.ts',
    'agent-runner': 'src/agents/agent-runner.ts',
  },
  format:   ['esm'],
  outDir:   'dist',
  external: ['vscode'],
  dts:      false,
  splitting: false,
  clean:    false,
});
