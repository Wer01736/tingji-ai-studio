import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { api } from './server/gemini.mjs'

const port = Number(process.env.PORT || 3000)
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'tingji-api',
      configureServer(s) {
        s.middlewares.use(api)
      },
      configurePreviewServer(s) {
        s.middlewares.use(api)
      },
    },
  ],
  server: {
    port,
    allowedHosts: [
      '.run.app',
      '.cloudworkstations.dev',
      '.aistudio.google.com',
      '.usercontent.goog',
    ],
  },
  preview: { port },
  build: { target: 'es2022', sourcemap: false },
})
