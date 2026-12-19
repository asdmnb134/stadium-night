import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5195, strictPort: true, host: '127.0.0.1' },   // Spotify only accepts 127.0.0.1 redirects
  base: './',                // works from any folder, e.g. https://<user>.github.io/<repo>/
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
