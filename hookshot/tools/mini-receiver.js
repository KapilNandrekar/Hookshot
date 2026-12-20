const http = require('http');

let downUntil = null;
const counts = {};   // name -> arrival timestamps (ms)

// Groups arrivals into fixed 1-second windows, each starting at its first request
function windowStats(list) {
  const ts = [...list].sort((a, b) => a - b);
  const windows = [];
  let i = 0;
  while (i < ts.length) {
    const start = ts[i];
    let j = i;
    while (j < ts.length && ts[j] < start + 1000) j++;
    windows.push(j - i);
    i = j;
  }
  return { total: ts.length, maxPerFixedWindow: Math.max(0, ...windows), windows };
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  req.on('data', () => {});
  req.on('end', () => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    // Test helpers (not logged)
    if (u.pathname.startsWith('/stats/')) return json(200, windowStats(counts[u.pathname.slice(7)] || []));
    if (u.pathname.startsWith('/reset/')) { counts[u.pathname.slice(7)] = []; return json(200, { ok: true }); }

    console.log(new Date().toISOString(), req.method, req.url,
      'event=', req.headers['x-hookshot-event-id'],
      'delivery=', req.headers['x-hookshot-delivery-id']);

    // /count/<name>: records the arrival time, answers 200 at once
    if (u.pathname.startsWith('/count/')) {
      (counts[u.pathname.slice(7)] ||= []).push(Date.now());
      return json(200, { ok: true });
    }

    // /down?minutes=2: 503 until N minutes after the first call, then 200
    if (u.pathname === '/down') {
      if (!downUntil) downUntil = Date.now() + (Number(u.searchParams.get('minutes')) || 2) * 60000;
      if (Date.now() < downUntil) { res.writeHead(503); return res.end('down'); }
      res.writeHead(200); return res.end('{"ok":true}');
    }

    // /429?after=20: 429 with Retry-After: 20
    if (u.pathname === '/429') {
      res.writeHead(429, { 'Retry-After': u.searchParams.get('after') || '5' });
      return res.end('slow down');
    }

    const delay = u.pathname === '/slow' ? Number(u.searchParams.get('ms')) || 0 : 0;
    setTimeout(() => {
      if (u.pathname === '/fail') { res.writeHead(500); return res.end('boom'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }, delay);
  });
}).listen(4000, () => console.log('mini receiver on :4000'));