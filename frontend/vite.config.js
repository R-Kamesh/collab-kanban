import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In `npm run dev`, /api and /socket.io are proxied to the backend so the browser sees a single
// origin — the SameSite=strict refresh cookie then works exactly as it does behind nginx.
const proxyTarget = process.env.VITE_PROXY_TARGET || 'http://localhost:5000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: proxyTarget,
        changeOrigin: false,
      },
      '/socket.io': {
        target: proxyTarget,
        ws: true,
        changeOrigin: false,
      },
    },
  },
  // Unit tests (Vitest) live next to the code; browser tests in e2e/ run under Playwright.
  test: {
    include: ['src/**/*.test.{js,jsx}'],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          dnd: ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
        },
      },
    },
  },
});
