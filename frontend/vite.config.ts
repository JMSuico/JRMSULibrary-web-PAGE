import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, type UserConfig } from 'vite';
import type { Drop } from 'esbuild';
import { seoPrerenderPlugin } from './src/Libs/seoPrerenderPlugin';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), seoPrerenderPlugin(process.env.VITE_APP_MODE || 'webpage')],
    resolve: {
      alias: {
        '@/Shared': path.resolve(__dirname, './src/Shared'),
        '@/Hooks': path.resolve(__dirname, './src/Hooks'),
        '@/LayoutBars': path.resolve(__dirname, './src/LayoutBars'),
        '@/LayoutStyles': path.resolve(__dirname, './src/LayoutStyles'),
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâ€”file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      port: 3000,
      strictPort: false, // Will try 3000, if taken will gracefully fallback to 3001
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
        '/media': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
        '/ws': {
          target: 'ws://127.0.0.1:8000',
          ws: true,
          changeOrigin: true,
        },
      },
    },
    esbuild: {
      drop: ['debugger', 'console'] as Drop[],
      legalComments: 'none' as const,
    },
    build: {
      sourcemap: false,
      minify: 'esbuild' as const,
      rollupOptions: {
        output: {
          chunkFileNames: 'assets/c-[hash].js',
          entryFileNames: 'assets/e-[hash].js',
          assetFileNames: 'assets/a-[hash].[ext]',
        },
      },
    },
  };
});

// ==========================================
// LIBRARY WIFI SERVERS (Saved for reference)
// http://192.168.15.194:3000/ 
// http://192.168.15.194:3001
// 
// CURRENT PESO WIFI (Dynamic IP)
// http://10.0.0.102:3000/
// ==========================================
