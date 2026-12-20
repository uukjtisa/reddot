// Static server for the e2e pages and media, with HTTP Range support (video
// seeking needs it). Serves tests/e2e/site and tests/e2e/media.
//
// Options make it a hostile video host for the scenarios that need one:
//   cors: false     never answer CORS (a page on another origin gets a
//                   video it cannot read)
//   referer: 'x'    refuse (403) media requests whose Referer does not start
//                   with x (a hotlink check)
// and /hang/<path> serves /media/<path>, except that segments (.ts, .m4s)
// are never answered (a stream that stalls mid-copy); /slow/<path> answers
// each segment 1.5 s late (a copy long enough to watch its progress);
// /go?to=<address> sends the request on to another server (TikTok's way);
// /soft/<path> answers a request that names no page with a web page and a
// success code, as some sites refuse; /odd/junk.mp4 is no video at all, and
// /odd/words.mp4 is subtitles that call themselves video/mp4 (TikTok's way).

import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mp4': 'video/mp4',
  '.m4s': 'video/iso.segment',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
  '.css': 'text/css',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.opus': 'audio/ogg',
};

// site and media are the folders behind / and /media/ (the README's
// screenshots serve their demo site with them); mounts maps more prefixes
// to folders, e.g. { '/kit/': <extension/kit> }.
export function serve(port = 0, { cors = true, referer = null, site = join(ROOT, 'site'), media = join(ROOT, 'media'), mounts = {} } = {}) {
  const hung = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    // Every page asks for one; a 404 here was the unexplained console error
    // printed with failing scenarios.
    if (p === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    if (p.startsWith('/hang/')) {
      if (/\.(ts|m4s)$/.test(p)) {
        hung.add(res);
        req.on('close', () => hung.delete(res));
        return; // never answered
      }
      p = `/media/${p.slice(6)}`;
    }
    if (p === '/go') {
      res.writeHead(302, { Location: url.searchParams.get('to') }).end();
      return;
    }
    if (p.startsWith('/odd/')) {
      const body = p.endsWith('words.mp4') ? Buffer.from(`WEBVTT\n\n${'00:01.000 --> 00:02.000\nhello\n\n'.repeat(80)}`) : Buffer.from(Array.from({ length: 6000 }, (_, i) => (i * 73 + (i >> 5)) % 256));
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': body.length }).end(body);
      return;
    }
    if (p.startsWith('/soft/')) {
      if (!req.headers.referer) {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>No</title>${'<p>Please watch this on our site.</p>'.repeat(40)}`);
        return;
      }
      p = `/media/${p.slice(6)}`;
    }
    if (p.startsWith('/slow/')) {
      if (/\.(ts|m4s)$/.test(p)) await new Promise((r) => setTimeout(r, 1500));
      p = `/media/${p.slice(6)}`;
    }
    if (referer && p.startsWith('/media/') && !(req.headers.referer || '').startsWith(referer)) {
      res.writeHead(403, { 'Content-Type': 'text/html' }).end('<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD></HTML>');
      return;
    }
    const allow = cors ? { 'Access-Control-Allow-Origin': '*' } : {};
    const mount = Object.keys(mounts).find((m) => p.startsWith(m));
    const base = normalize(mount ? mounts[mount] : p.startsWith('/media/') ? media : site);
    const file = normalize(join(base, mount ? p.slice(mount.length) : p.startsWith('/media/') ? p.slice(7) : p === '/' ? 'play.html' : p));
    if (!file.startsWith(base) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    const size = statSync(file).size;
    const type = TYPES[extname(file)] || 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...allow });
      createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ...allow });
      createReadStream(file).pipe(res);
    }
  });
  const close = server.close.bind(server);
  server.close = (cb) => {
    for (const r of hung) r.destroy();
    server.closeAllConnections?.();
    return close(cb);
  };
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  serve(Number(process.argv[2]) || 8787).then(({ port }) => console.log(`serving on http://127.0.0.1:${port}/`));
}
