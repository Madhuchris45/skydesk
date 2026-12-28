import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        hud: path.resolve(__dirname, 'src/renderer/hud/hud.html'),
        overlay: path.resolve(__dirname, 'src/renderer/overlay/overlay.html'),
        settings: path.resolve(__dirname, 'src/renderer/settings/settings.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
