import fs from 'node:fs';
import {createHash} from 'node:crypto';
const root=(process.argv[2] || 'build')+'/';
const files=fs.readdirSync(root,{recursive:true}).filter(f=>fs.statSync(root+f).isFile() &&
  (/^radio\/[-\p{L}\p{M}\p{N}_]+\/(?:index\.html|__data\.json)$/u.test(f) || /^(?:_app\/|brand\/)/.test(f) || ['manifest.webmanifest','tone.wav','index.html','المكتبة/index.html','radio/index.html','verses/mushaf/index.html','verses/search/index.html'].includes(f))).sort();
const code=fs.readFileSync('scripts/sw.js','utf8');
const hash=createHash('sha256').update(code);
for (const f of files) hash.update(f).update(fs.readFileSync(root+f));
const urls=files.map(f=>new URL('/'+f.replace(/(^|\/)index\.html$/,'$1'),'https://localhost').pathname);
fs.writeFileSync(root+'sw.js','const shell='+JSON.stringify(urls)+', cacheName="fathaker-shell-'+hash.digest('hex')+'";\n'+code);
