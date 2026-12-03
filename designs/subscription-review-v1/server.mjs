import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = dirname(fileURLToPath(import.meta.url));
// compact.css is a design-only override; no product resources are served.
const files = { '/': ['index.html','text/html; charset=utf-8'], '/index.html': ['index.html','text/html; charset=utf-8'], '/style.css': ['style.css','text/css; charset=utf-8'], '/app.js': ['app.js','text/javascript; charset=utf-8'], '/brand.png': ['brand.png','image/png'] };
const server = createServer(async (req,res) => {
  files['/compact.css'] = ['compact.css','text/css; charset=utf-8'];
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (!files[pathname]) {res.writeHead(404);res.end('Not found');return;}
  try {const [file,type]=files[pathname];res.writeHead(200, {'Content-Type':type,'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'"});res.end(await readFile(join(root,file)));}
  catch {res.writeHead(500);res.end('Unable to read preview');}
});
server.listen(Number(process.argv[2] || 0),'127.0.0.1',()=>console.log(`Routa subscription preview: http://127.0.0.1:${server.address().port}/`));
