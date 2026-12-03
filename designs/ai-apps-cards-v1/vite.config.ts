import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // node_modules is a junction to the original prototype; keep our dep cache separate so 4173 is untouched.
  cacheDir: '.vite-cache',
  server: {
    host: '127.0.0.1',
    port: 4177,
    strictPort: false,
  },
});
