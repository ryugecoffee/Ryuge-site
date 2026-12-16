import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Vercel sets VERCEL_ENV at build time ("production" | "preview" | "development").
// Only a production build may talk to the live payment server; everything else is
// pinned to the isolated sandbox (see src/lib/paymentEnv.js).
const deployEnv = process.env.VERCEL_ENV === 'production' ? 'production' : 'sandbox'

// Each product's own HTML page, in three languages (scripts/prerender.mjs), after the build. A failure fails the build,
// so a deployment never goes out without dist/app.html (vercel.json sends every other address to it).
function prerenderPages() {
  let outDir = 'dist'
  return {
    name: 'ryuge-prerender-pages',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      const { prerender } = await import(pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'scripts/prerender.mjs')).href)
      const written = prerender(outDir)
      this.info?.(`prerendered ${written.length} pages`)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), prerenderPages()],
  define: {
    __RYUGE_DEPLOY_ENV__: JSON.stringify(deployEnv),
  },
})
