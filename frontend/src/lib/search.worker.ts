import {active} from './db';
import {find, type Query} from './search';
let rows: ReturnType<typeof active> | undefined;
let latest = 0;
self.onmessage = async ({data}: MessageEvent<{seq:number, query:Query}>) => {
  latest = data.seq;
  try {
    const current = await (rows ??= active());
    if (!current) throw Error();
    if (data.seq !== latest) return;
    const hits = find(current.library,data.query);
    const ids = Uint32Array.from(hits,r=>r.id);
    const preview = hits.slice(0,12).map(({id,verse})=>({id,verse}));
    self.postMessage({seq:data.seq,ids,preview}, {transfer:[ids.buffer]});
  } catch {
    rows = undefined;
    self.postMessage({seq:data.seq,error:true});
  }
};
