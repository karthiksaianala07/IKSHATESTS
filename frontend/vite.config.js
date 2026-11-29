import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '../components/LatexRenderer': path.resolve(__dirname, 'src/components/LatexRenderView.jsx'),
      './LatexRenderer': path.resolve(__dirname, 'src/components/LatexRenderView.jsx'),
      '@/components/LatexRenderer': path.resolve(__dirname, 'src/components/LatexRenderView.jsx')
    }
  },
  server: {
    watch: {
      ignored: ['**/components_corrupted/**']
    },
    proxy: {
      '/api': {
        // Using 127.0.0.1 instead of localhost avoids DNS resolution issues on Windows
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        secure: false,
      }
    }
  },
  preview: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        secure: false,
      }
    }
  }
})
