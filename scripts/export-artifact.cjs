const fs = require('node:fs');
const path = require('node:path');

function exportArtifact(web) {
  const first = web.indexOf('<title>Rumbo</title>');
  const worker = web.indexOf("<script>if('serviceWorker' in navigator)", first);
  const body = web.indexOf('<div class="deco"', worker);
  const end = web.indexOf('<!-- FIREBASE WEB -->', body);
  if (first < 0 || worker <= first || body <= worker || end <= body) {
    throw new Error('No se encuentra el contenido de Rumbo dentro de la página web.');
  }
  return web.slice(first, worker) + web.slice(body, end).trimEnd() + '\n';
}

if (require.main === module) {
  const web = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const fragment = exportArtifact(web);
  if (process.argv[2]) fs.writeFileSync(process.argv[2], fragment);
  else process.stdout.write(fragment);
}

module.exports = exportArtifact;
