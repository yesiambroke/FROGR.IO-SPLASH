import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Local dev: the browser talks to the relay through /api, same origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    host: '127.0.0.1',
    proxy: {
      '/api': { target: 'http://127.0.0.1:8791', changeOrigin: false },
      '/ws': { target: 'ws://127.0.0.1:8791', ws: true, changeOrigin: false },
    },
  },
  preview: {
    port: 5180,
    strictPort: true,
    host: '127.0.0.1',
    proxy: {
      '/api': { target: 'http://127.0.0.1:8791', changeOrigin: false },
      '/ws': { target: 'ws://127.0.0.1:8791', ws: true, changeOrigin: false },
    },
  },
})
