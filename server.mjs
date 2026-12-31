import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import sirv from 'sirv'
import { api } from './server/gemini.mjs'

if (!existsSync('dist/index.html')) throw Error('請先執行 npm run build')
const clientPath = 'firebase-applet-config.json'
const authDomain = existsSync(clientPath)
  ? JSON.parse(readFileSync(clientPath, 'utf8')).authDomain
  : ''
const frame = /^[a-z0-9-]+\.firebaseapp\.com$/.test(authDomain) ? ' https://' + authDomain : ''
const csp = [
  "default-src 'self'",
  "script-src 'self'" + (frame ? ' https://apis.google.com https://www.gstatic.com' : ''),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:" + (frame ? ' https://lh3.googleusercontent.com' : ''),
  "media-src 'self' blob:", "worker-src 'self' blob:",
  "frame-src 'self'" + (frame ? ' https://accounts.google.com' + frame : ''),
  "connect-src 'self'" + (frame ? ' https://www.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://apis.google.com https://www.gstatic.com' + frame : ''),
  "base-uri 'none'", "form-action 'none'", "object-src 'none'",
].join('; ')
const assets = sirv('dist', {
  etag: true,
  single: false,
  setHeaders(res, path) {
    res.setHeader(
      'Cache-Control',
      path.endsWith('.html') ? 'no-store' : 'no-cache',
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      csp,
    )
  },
})
createServer((req, res) => api(req, res, () => assets(req, res))).listen(
  Number(process.env.PORT || 3000),
  process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
)
