import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// VITE_BASE is the URL path the built app is served from, e.g. "/rag-app/"
// when nginx serves it at https://host/rag-app/. Default "/" (site root).
// Like VITE_API_URL, it is read at build time, from the environment or a
// .env file in this folder.
function basePath(value) {
  const trimmed = (value || '').trim().replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}/` : '/'
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [react()],
    base: basePath(env.VITE_BASE),
  }
})
