import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const API = 'http://127.0.0.1:3000'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  // `npm run dev` reloads the page as you edit it, and needs `npm start` running for the API.
  // Signing in comes back to port 3000, but the cookie works on both.
  server: {
    host: '127.0.0.1',
    proxy: {
      // With only '/api', it would take web/api.ts too.
      '^/api/': {
        target: API,
        configure: (proxy) =>
          // The API refuses changes from other origins, and this page is served from another port.
          proxy.on('proxyReq', (request, { headers }) => {
            if (headers.origin === `http://${headers.host}`) request.setHeader('origin', API)
          }),
      },
    },
  },
})
