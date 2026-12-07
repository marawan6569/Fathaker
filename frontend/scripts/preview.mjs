// Loopback-only preview of a completed static build, including compressed delivery.
import http from "node:http";
import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
const root = path.resolve(process.argv[2] || "build");
const port = Number(process.argv[3] || 4185);
const mime = { html:"text/html; charset=utf-8",js:"text/javascript",json:"application/json",css:"text/css",svg:"image/svg+xml",png:"image/png",webp:"image/webp",woff2:"font/woff2",ttf:"font/ttf",wav:"audio/wav", webmanifest:"application/manifest+json" };
await stat(path.join(root,"index.html"));
http.createServer(async (req,res) => {
  try {
    if (!["GET","HEAD"].includes(req.method)) { res.writeHead(405).end(); return; }
    const url = new URL(req.url,"http://localhost");
    const name = decodeURIComponent(url.pathname);
    const file = path.resolve(root,"."+name+(name.endsWith("/") ? "index.html" : ""));
    if (!file.startsWith(root+path.sep)) {res.writeHead(404).end();return;}
    const ext = path.extname(file).slice(1);
    const type = mime[ext] || "application/octet-stream";
    let body = await readFile(file);
    const headers = {"Content-Type":type,"Vary":"Accept-Encoding",
      "Cache-Control":name.startsWith("/_app/immutable/") ? "public, max-age=31536000, immutable" : "no-cache"};
    if (/gzip/.test(req.headers["accept-encoding"] || "") && !["woff2","png","webp","wav"].includes(ext)) {
      body = gzipSync(body); headers["Content-Encoding"]="gzip";
    }
    res.writeHead(200,{...headers,"Content-Length":body.length}).end(req.method==="HEAD" ? undefined : body);
  } catch {res.writeHead(404).end();}
}).listen(port,"127.0.0.1",()=>console.log("http://127.0.0.1:"+port));
