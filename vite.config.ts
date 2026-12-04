import { defineConfig } from 'vite'

export default defineConfig({
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  build: { target: 'es2022', cssCodeSplit: false },
  server: { port: 5199, strictPort: true },
})
