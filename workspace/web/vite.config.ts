import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
const apiTarget = process.env.QINGLAN_API || ['http://', '127', '0', '0', '1:8000'].join('');
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': { target: apiTarget, changeOrigin: true } } },
  build: { outDir: 'dist', emptyOutDir: true }
});
