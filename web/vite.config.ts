import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

function pageSecurityPolicy(apiUrl: string): Plugin {
  return {
    name: 'status-monitor-page-security-policy',
    apply: 'build',
    transformIndexHtml: () => {
      const api = new URL(apiUrl)
      if (api.protocol !== 'https:' && api.protocol !== 'http:') {
        throw new Error('VITE_API_BASE_URL must be an HTTP or HTTPS URL.')
      }
      const policy = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        `connect-src 'self' ${api.origin}`,
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ')
      return [{
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
        injectTo: 'head-prepend',
      }]
    },
  }
}

// GitHub Pages will serve this project at /status-monitor/.
export default defineConfig(({ mode }) => ({
  base: '/status-monitor/',
  plugins: [
    react(),
    pageSecurityPolicy(loadEnv(mode, process.cwd()).VITE_API_BASE_URL?.trim() || 'http://127.0.0.1:8000'),
  ],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
}))
