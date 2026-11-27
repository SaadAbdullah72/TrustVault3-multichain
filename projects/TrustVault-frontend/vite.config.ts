import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * Midnight (Ledger 9) proving middleware. Node-only packages live in scripts/midnight-api.mjs and are
 * loaded lazily server-side so none of them reach the browser bundle.
 */
function midnightApiPlugin(): Plugin {
  const apiModuleUrl = pathToFileURL(path.resolve(__dirname, 'scripts/midnight-api.mjs')).href
  const routes: Record<string, string> = {
    '/api/midnight/commitment': 'handleCommitment',
    '/api/midnight/state': 'handleState',
    '/api/midnight/prepare-deploy': 'handlePrepareDeploy',
    '/api/midnight/prepare-call': 'handlePrepareCall',
    '/api/midnight/confirm': 'handleConfirm',
    '/api/midnight/explorer': 'handleExplorer',
  }
  const attach = (use: (route: string, fn: (req: any, res: any) => void) => void) => {
    for (const [route, handler] of Object.entries(routes)) {
      use(route, async (req, res) => {
        try {
          const mod = await import(/* @vite-ignore */ apiModuleUrl)
          await mod[handler](req, res)
        } catch (err) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
        }
      })
    }
  }
  return {
    name: 'trustvault-midnight-api',
    configureServer(server) {
      attach(server.middlewares.use.bind(server.middlewares))
    },
    configurePreviewServer(server) {
      attach(server.middlewares.use.bind(server.middlewares))
    },
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    midnightApiPlugin(),
    nodePolyfills({
      globals: {
        Buffer: true,
      },
    }),
  ],
  optimizeDeps: {
    include: [
      '@solana/web3.js',
      '@solana/wallet-adapter-base',
      '@solana/wallet-adapter-react',
      '@solana/wallet-adapter-react-ui',
      '@solana/wallet-adapter-wallets',
      '@coral-xyz/anchor',
    ],
    esbuildOptions: {
      sourcemap: false,
    },
  },
  server: {
    hmr: {
      overlay: false,
    },
  },
})
