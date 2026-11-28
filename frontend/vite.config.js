import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    // Fail instead of silently switching ports, so the backend CORS
    // setting and Playwright always point at the right URL.
    strictPort: true,
  },
});
