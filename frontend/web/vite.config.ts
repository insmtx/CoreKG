import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react-swc'
import { fileURLToPath, URL } from 'node:url'
import AutoImport from 'unplugin-auto-import/vite'
import { defineConfig } from 'vite'
import svgr from 'vite-plugin-svgr'

// 本地联调：默认对齐 compose 端口，可用环境变量指向自定义实例。
const corekgUrl = process.env.COREKG_URL ?? 'http://127.0.0.1:18080'
const insgraphUrl = process.env.INSGRAPH_URL ?? 'http://127.0.0.1:18081'
const insgraphProxy = { target: insgraphUrl, changeOrigin: true }

// https://vite.dev/config/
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
    {
      // 为 script 标签引入查询参数；module 入口不能加，否则浏览器按两个 URL
      // 各执行一次入口 chunk，React 变成两份，hooks 直接报 invalid hook call。
      name: 'js-query',
      transformIndexHtml: (html) => {
        const ts = Date.now()
        return html.replace(
          /<script\s+(?![^>]*\btype=["']module["'])[^>]*src=["'](\/[^"']+\.js(\?[^"'])*)["'][^>]*><\/script>/g,
          (match, src, query) => {
            return match.replace(src, `${src}${query ? '&' : '?'}${ts}`)
          },
        )
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      Graph: fileURLToPath(new URL('./src/pages/graph/common.ts', import.meta.url)),
      Personnel: fileURLToPath(new URL('./src/pages/personnel/common.ts', import.meta.url)),
    },
  },
  base: '/',
  server: {
    host: '127.0.0.1',
    proxy: {
      // 图谱相关前缀归 insgraph，其余 /v3 归 corekg；网关生产按同样前缀分流。
      '/v3/graphs': insgraphProxy,
      '/v3/recognitions': insgraphProxy,
      '/v3/extractions': insgraphProxy,
      '/v3/reviews': insgraphProxy,
      '/v3/entities': insgraphProxy,
      '/v3/relations': insgraphProxy,
      '/v3/facts': insgraphProxy,
      '/v3/events': insgraphProxy,
      '/v3': { target: corekgUrl, changeOrigin: true },
      '/coze': { target: 'http://localhost:8088', changeOrigin: true },
    },
    port: 5173,
    hmr: {
      overlay: true,
    },
  },
})
