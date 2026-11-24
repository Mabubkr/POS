// QA helper: one origin for the browser pane. /api and /uploads -> backend (3000), everything else -> dashboard QA build (3011).
const http = require('http');
const route = (url) => (url.startsWith('/api/') || url.startsWith('/uploads/')) ? 3000 : 3011;
http.createServer((req, res) => {
  const p = http.request({ host: '127.0.0.1', port: route(req.url), path: req.url, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
  });
  p.on('error', (e) => { res.writeHead(502); res.end('proxy error: ' + e.message); });
  req.pipe(p);
}).listen(3010, () => console.log('QA proxy on 3010'));
