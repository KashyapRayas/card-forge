import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import cardForge from './tools/card-forge-plugin.js'

// base './' keeps the built files working from any path, e.g. https://<user>.github.io/card-forge/.
// cardForge only does anything under `vite dev` with FORGE_SITE set (see README).
export default defineConfig({
  base: './',
  plugins: [react(), cardForge()],
})
