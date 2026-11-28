/**
 * Standalone HTTP server for Midnight proving middleware (for Vercel + remote VPS/Railway/Render).
 * Local dev uses Vite middleware; production sets VITE_MIDNIGHT_API_URL to this server's URL.
 */
import http from 'http'
import {
  handleCommitment,
  handleState,
  handlePrepareDeploy,
  handlePrepareCall,
  handleConfirm,
  handleExplorer,
} from './midnight-api.mjs'

const PORT = Number(process.env.PORT || 8787)
const routes = {
  '/api/midnight/commitment': handleCommitment,
  '/api/midnight/state': handleState,
  '/api/midnight/prepare-deploy': handlePrepareDeploy,
  '/api/midnight/prepare-call': handlePrepareCall,
  '/api/midnight/confirm': handleConfirm,
  '/api/midnight/explorer': handleExplorer,
}

http
  .createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.end()
      return
    }
    const pathname = new URL(req.url || '/', 'http://localhost').pathname
    const handler = routes[pathname]
    if (!handler) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: false, error: 'Not found' }))
      return
    }
    await handler(req, res)
  })
  .listen(PORT, () => {
    console.log(`Midnight API server listening on http://0.0.0.0:${PORT}`)
  })
