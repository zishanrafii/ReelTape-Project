// VALIDATION-ONLY substitute for `vite dev` (Vite cannot be installed here).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const ROOT = process.argv[2], PORT = +process.argv[3] || 5195;
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml' };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  if (u.searchParams.has('url')) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`export default ${JSON.stringify(p)};`); }
  for (const base of [ROOT, path.join(ROOT, 'public')]) {
    const f = path.join(base, p);
    if (f.startsWith(base) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); return fs.createReadStream(f).pipe(res); }
  }
  res.writeHead(404); res.end('not found');
}).listen(PORT, () => console.log('listening', PORT));
