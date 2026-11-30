const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const exportArtifact = require('./export-artifact.cjs');

const root = path.join(__dirname, '..');
const files = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['sw.js', 'text/javascript; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json'],
  ...[180, 192, 512].map(size => [`icon-${size}.png`, 'image/png']),
]);

async function serve(request, response) {
  const {pathname} = new URL(request.url, 'http://localhost');
  if (pathname === '/' || pathname === '/rumbo') {
    response.writeHead(302, {Location: '/rumbo/'});
    return response.end();
  }
  if (pathname === '/artifact/') {
    const fragment = exportArtifact(await fs.readFile(path.join(root, 'index.html'), 'utf8'));
    response.writeHead(200, {'Content-Type': files.get('index.html')});
    return response.end('<!doctype html><html lang="es"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      fragment.replace('<div class="deco"', '</head><body><div class="deco"') + '</body></html>');
  }
  const file = pathname === '/rumbo/' ? 'index.html' : pathname.slice('/rumbo/'.length);
  if (!pathname.startsWith('/rumbo/') || !files.has(file)) {
    response.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
    return response.end('Página no encontrada');
  }
  const body = await fs.readFile(path.join(root, file));
  response.writeHead(200, {'Content-Type': files.get(file), 'Cache-Control': 'no-cache'});
  response.end(body);
}

async function preview(port = 0) {
  const server = http.createServer((request, response) => {
    serve(request, response).catch(() => {
      response.writeHead(500);
      response.end('Error al cargar Rumbo');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {server, origin: `http://127.0.0.1:${server.address().port}`};
}

if (require.main === module) {
  preview(Number(process.argv[2] || 8765)).then(({origin}) => {
    console.log(`Rumbo disponible en ${origin}/rumbo/`);
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = preview;
