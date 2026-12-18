import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: {
      // The `obsidian` npm package only ships type declarations; point it at a
      // minimal Node stub so tests can import plugin modules (settings loading).
      obsidian: fileURLToPath(new URL('./tests/stubs/obsidian.ts', import.meta.url)),
    },
  },
  test: {
    setupFiles: ['./tests/setup-window.ts'],
  },
})
