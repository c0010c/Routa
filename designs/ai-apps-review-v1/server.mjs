import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const root=new URL('./',import.meta.url);
const files={'/':['index.html','text/html'],'/style.css':['style.css','text/css'],'/app.js':['app.js','text/javascript'],'/apps.json':['apps.json','application/json'],'/brand.svg':['brand.svg','image/svg+xml']};
createServer(async(req,res)=>{const f=files[new URL(req.url,'http://localhost').pathname];if(!f){res.writeHead(404);res.end();return}try{res.writeHead(200,{'Content-Type':f[1]+'; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'"});res.end(await readFile(new URL(f[0],root)))}catch{res.writeHead(500);res.end('Preview unavailable')}}).listen(31612,'127.0.0.1',()=>console.log('Routa AI apps preview: http://127.0.0.1:31612/'));
