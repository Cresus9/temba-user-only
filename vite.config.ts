import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Release id attached to crash reports (Netlify sets COMMIT_REF at build).
const appRelease =
  process.env.COMMIT_REF || process.env.npm_package_version || 'dev';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(rootDir, 'src') },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || 'http://localhost:3000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, '')
      }
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'chart-vendor': ['chart.js', 'react-chartjs-2'],
          'map-vendor': ['leaflet', 'react-leaflet'],
          'globe-vendor': ['three', '@react-three/fiber', '@react-three/drei'],
          'supabase': ['@supabase/supabase-js']
        }
      }
    }
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom', 'chart.js', 'leaflet', '@supabase/supabase-js', 'three']
  },
  define: {
    __APP_RELEASE__: JSON.stringify(appRelease),
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV)
  },
  esbuild: {
    target: 'es2020'
  }
});