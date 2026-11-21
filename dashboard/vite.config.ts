import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// In development the page runs on Vite (port 5173) and forwards /api calls
// to the Python server. In daily use the Python server serves the built page itself.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
})
