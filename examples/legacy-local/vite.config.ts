import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: true,
    fs: {
      allow: ['.', fileURLToPath(new URL('../../docs/assets/', import.meta.url))],
    },
    proxy: { '/api': { target: 'http://127.0.0.1:4417', changeOrigin: true } },
  },
})
