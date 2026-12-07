// Exercise a private loopback build. Screenshots stay in the caller's evidence directory.
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
const origin = new URL(process.env.PREVIEW_ORIGIN).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const manifest = await (await fetch(origin + "/content/manifest.json")).json();
const out = process.env.EVIDENCE_DIR;
const browser = await chromium.launch();
const capture = (p, name) => out && p.screenshot({path:path.join(out,name+".png"),animations:"disabled"});
const ready = p => p.locator("#status[data-ready=true]").waitFor({state:"attached",timeout:90000});
try {
  const context = await browser.newContext({viewport:{width:1365,height:900},colorScheme:"light"});
  const p = await context.newPage();
  const problems=[];
  p.on("pageerror",e=>problems.push(e.message));
  const html = await (await fetch(origin)).text();
  for (const link of ["/verses/mushaf/","/verses/search/","/radio/"]) assert.ok(html.includes('href="'+link+'"'));
  assert.ok(html.includes('https://fathaker.com/'));
  let unblock;
  const hold = new Promise(resolve=>unblock=resolve);
  await context.route("**/content/"+manifest.sha256+".json",async route=>{await hold;await route.continue();});
  await p.goto(origin);
  await p.locator(".library-notice").waitFor();
  await capture(p,"offline-install-light");
  await p.getByLabel("إغلاق الإشعار").click();
  assert.equal(await p.locator(".library-notice").count(),0);
  unblock();
  await ready(p);
  await p.locator(".library-notice").filter({hasText:"جاهزة دون اتصال"}).waitFor();
  await capture(p,"offline-ready-light");
  await p.getByLabel("إغلاق الإشعار").click();
  assert.equal(await p.locator("footer button, footer select, footer audio").count(),0);
  assert.equal(await p.getByText("نغمة تجريبية",{exact:true}).count(),0);
  assert.equal(await p.locator("footer .social-icons a").count(),5);
  await capture(p,"web-home-desktop-light");
  await p.locator("footer").scrollIntoViewIfNeeded();
  if(out) await p.locator("footer").screenshot({path:path.join(out,"web-footer-light.png")});
  await p.evaluate(()=>window.scrollTo(0,0));
  await p.locator(".theme-toggle").click();
  await p.setViewportSize({width:390,height:844});
  await capture(p,"web-home-mobile-dark");
  if(out) await p.locator("footer").screenshot({path:path.join(out,"web-footer-dark.png")});
  await p.evaluate(()=>window.scrollTo(0,0));
  await p.locator(".theme-toggle").click();
  await capture(p,"web-home-mobile-light");
  // Exercise the browser prompt contract with a controllable platform event.
  await p.evaluate(()=>{
    const event=new Event("beforeinstallprompt",{cancelable:true});
    event.prompt=async()=>{window.promptCalls=(window.promptCalls||0)+1};
    event.userChoice=Promise.resolve({outcome:"accepted"});
    window.dispatchEvent(event);
  });
  await p.getByRole("button",{name:"تثبيت فذكر"}).click();
  assert.equal(await p.evaluate(()=>window.promptCalls),1);
  await p.goto(origin+"/المكتبة/");
  await ready(p);
  assert.equal(await p.getByRole("button",{name:"استئناف",exact:true}).count(),0);
  await capture(p,"web-settings-mobile");
  await p.locator(".theme-toggle").click();
  assert.equal(await p.locator('.settings [data-theme-choice="dark"]').getAttribute("aria-pressed"),"true");
  const peer=await context.newPage();
  await peer.goto(origin+"/المكتبة/");await ready(peer);
  await p.getByRole("button",{name:"إيقاف التحديثات التلقائية"}).click();
  await peer.locator('#status[data-phase="paused"]').waitFor({state:"attached"});
  await peer.getByRole("button",{name:"استئناف"}).click();
  await p.locator('#status[data-phase="ready"]').waitFor({state:"attached"});
  await peer.close();
  await p.goto(origin+"/");
  await ready(p);
  assert.equal(await p.locator(".library-notice").count(),0);
  for(const width of [320,390,768,1365]){
    await p.setViewportSize({width,height:800});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  await context.close();
  for (const scenario of ["waiting","storage","paused"]) {
    const c=await browser.newContext({colorScheme:"dark",viewport:{width:390,height:844}});
    await c.addInitScript(kind=>{
      if(kind==="waiting") Object.defineProperty(navigator,"connection",{value:{saveData:true}});
      if(kind==="storage") navigator.storage.estimate=async()=>({quota:1024,usage:1000});
    },scenario);
    const q=await c.newPage();
    if(scenario==="paused") {
      await c.route("**/content/manifest.json",route=>route.abort("failed"));
    }
    await q.goto(origin);
    if(scenario==="paused"){
      await q.locator(".library-notice").getByRole("button",{name:"إيقاف التنزيل"}).click();
    }
    await q.locator('#status[data-phase="'+scenario+'"][data-ready=false]').waitFor({state:"attached",timeout:90000});
    if(scenario==="paused"){
      await capture(q,"offline-paused-mobile-dark");
      await q.reload();
      await q.locator('#status[data-phase="paused"]').waitFor({state:"attached"});
      await c.unroute("**/content/manifest.json");
      await q.getByRole("button",{name:"استئناف"}).click();await ready(q);
    }
    await c.close();
  }
  assert.deepEqual(problems,[]);
  console.log("PASS homepage, footer, responsive geometry, opt-in app prompt, dismissal without pause, readiness, success deduplication, Save-Data, quota, persisted pause and resume");
} finally {await browser.close();}
