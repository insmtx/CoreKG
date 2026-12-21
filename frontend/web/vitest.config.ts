import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react-swc'
import { fileURLToPath, URL } from 'node:url'
import AutoImport from 'unplugin-auto-import/vite'
import { defineConfig } from 'vitest/config'
import svgr from 'vite-plugin-svgr'

export default defineConfig({
  plugins: [
    react(),
    svgr(),
    tailwindcss(),
    AutoImport({
      imports: ['react', 'react-router-dom'],
      dirs: ['./api'],
      dts: './src/auto-imports.d.ts',
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      Graph: fileURLToPath(new URL('./src/pages/graph/common.ts', import.meta.url)),
      Personnel: fileURLToPath(new URL('./src/pages/personnel/common.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    setupFiles: ['./tests/setup.ts'],
    css: false,
    maxWorkers: 4,
    testTimeout: 60000,
  },
})
