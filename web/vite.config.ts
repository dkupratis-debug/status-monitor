import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// GitHub Pages will serve this project at /status-monitor/.
export default defineConfig({
  base: '/status-monitor/',
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})
