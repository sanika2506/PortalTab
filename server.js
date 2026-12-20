import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain'
};

export const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const name = path === '/' ? '/index.html' : path;
    if (!/^\/(fonts\/)?[\w.-]+$/.test(name) || !types[extname(name)]) throw Error();
    const body = await readFile(new URL('./public' + name, import.meta.url));
    res.writeHead(200, { 'Content-Type': types[extname(name)], 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  server.listen(8080, '127.0.0.1', () => console.log('PortalTab at http://127.0.0.1:8080/'));
}
