import { verifyPages, verifyQueries } from "./corpus-checks.mjs";
// Opt in with ANDROID_SERIAL pointing to a disposable emulator containing the debug APK.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const serial=process.env.ANDROID_SERIAL, out=process.env.EVIDENCE_DIR;
assert.match(serial || "",/^emulator-\d+$/);
const adb=(...args)=>execFileSync("adb",["-s",serial,...args],{encoding:"utf8"}).trim();
const shell=(...args)=>adb("shell",...args);
assert.equal(shell("getprop","ro.kernel.qemu"),"1");
const pkg="com.fathaker.app", ports=[], sockets=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,timeout=15000){
  const end=Date.now()+timeout;
  do {const result=await fn();if(result)return result;await delay(150);} while(Date.now()<end);
  throw Error("Timed out: "+label);
}
function screenshot(name) {
  if(out) fs.writeFileSync(path.join(out,name+".png"),execFileSync("adb",["-s",serial,"exec-out","screencap","-p"],{maxBuffer:8388608}));
}
async function tapSystemMediaAction(label) {
  // Android System UI exposes these controls through its accessibility tree.
  // The dedicated QA AVD uses the English locale.
  const id = await until(() => {
    shell("uiautomator", "dump", "/data/local/tmp/fathaker-shade.xml");
    const xml = shell("cat", "/data/local/tmp/fathaker-shade.xml");
    const node = xml.match(/<node\b[^>]+>/g)?.find(tag =>
      tag.includes('resource-id="com.android.systemui:id/action') &&
      tag.includes('content-desc="' + label + '"'));
    return node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  }, "system media " + label);
  const [left, top, right, bottom] = id.slice(1).map(Number);
  shell("input", "tap", String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2)));
}
async function attach(name=pkg){
  shell("am","start","-W","-n",name+"/.MainActivity");
  const pid=shell("pidof",name);
  const port=adb("forward","tcp:0","localabstract:webview_devtools_remote_"+pid);
  ports.push(port);
  const target=await until(async()=>{
    try{return (await(await fetch("http://127.0.0.1:"+port+"/json")).json())[0];}catch{return false;}
  },"WebView");
  const socket=new WebSocket(target.webSocketDebuggerUrl);sockets.push(socket);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let seq=0;
  return expression=>new Promise((resolve,reject)=>{
    const id=++seq, timer=setTimeout(()=>{socket.removeEventListener("message",listener);reject(Error("WebView evaluation timeout"));},240000);
    function listener(event){
      const msg=JSON.parse(event.data);if(msg.id!==id)return;
      socket.removeEventListener("message",listener);clearTimeout(timer);
      if(msg.error || msg.result.exceptionDetails)reject(Error(msg.result?.exceptionDetails?.exception?.description || JSON.stringify(msg.error)));
      else resolve(msg.result.result.value);
    }
    socket.addEventListener("message",listener);
    socket.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression,returnByValue:true,awaitPromise:true,userGesture:true}}));
  });
}
let evaluate;
const ready=()=>until(()=>evaluate('document.querySelector("#status")?.dataset.ready==="true"'),"verified library",90000);
const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
const nav=href=>click('.mobile-navigation a[href="'+href+'"]');
const audio=(action,extra={})=>evaluate("Capacitor.Plugins.FathakerAudio.command("+JSON.stringify({action,...extra})+")");
const osPhase=()=>shell("dumpsys","media_session").match(/package=com\.fathaker\.app\s[\s\S]*?state=PlaybackState \{state=(\d+)/)?.[1];
const phase=value=>until(async()=>(await audio("snapshot")).phase===value,"Media3 "+value,35000);
const plane=value=>shell("cmd","connectivity","airplane-mode",value?"enable":"disable");
const originalAirplane=shell("settings","get","global","airplane_mode_on")==="1";
async function recreateWhilePlaying(){
    const blocks=shell("am","stack","list").split(/\n\s*\n/);
    const task=blocks.find(b=>b.includes(" "+pkg+"/"+pkg+".MainActivity bounds="));
    assert.ok(task && (task.match(/taskId=/g)||[]).length===1);
    const id=task.match(/RootTask id=(\d+)/)[1];shell("am","stack","remove",id);await delay(800);
    assert.equal(osPhase(),"3");
    evaluate=await attach();await ready();
}
const report={};
async function test(name,fn){try{const details=await fn(); report[name]={status:"PASS",details};}catch(e){report[name]={status:"FAIL",reason:String(e)};}console.log(name,report[name]);}
try{
  if(process.argv.includes("--fresh")) {
    plane(true);
    assert.equal(shell("pm","clear",pkg),"Success");
  }
  evaluate=await attach();
  await test("airplane mode cold startup and packaged initialization",async()=>{
    plane(true);shell("am","force-stop",pkg);evaluate=await attach();await ready();
    const result=await evaluate('({url:location.href, network:navigator.onLine, native:!!document.querySelector(".native"),footer:!!document.querySelector("footer"),worker:!!navigator.serviceWorker.controller,overflow:document.documentElement.scrollWidth-innerWidth})');
    assert.deepEqual(result,{url:"https://localhost/",network:false,native:true,footer:false,worker:false,overflow:0});
    screenshot("native-home-light");return result;
  });
  await test("offline search and related verse",async()=>{
    await nav("/verses/search/");await until(()=>evaluate('!!document.querySelector("#search-text")'),"search route");
    await evaluate('(()=>{const e=document.querySelector("#search-text");e.value="الله";e.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#search-btn").click();})()');
    const hits=await until(()=>evaluate('Number(document.querySelector("#results")?.dataset.count)'),"search results");assert.ok(hits>1000);
    // Pick a real group from the packaged corpus. A broad search can legitimately return
    // a verse whose related-verse dialog contains no occurrences.
    await evaluate(`(async()=>{
      const manifest=await (await fetch("/content/manifest.json")).json();
      const book=await (await fetch("/content/"+manifest.sha256+".json")).json();
      const verse=book.verses.find(v=>v.id===book.occurrences[0].verse_id);
      const e=document.querySelector("#search-text");e.value=verse.verse_without_tashkeel;
      e.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#search-btn").click();
    })()`);
    await until(()=>evaluate('Number(document.querySelector("#results")?.dataset.count)===1'),"occurrence search");
    await click(".verse-mutashabihat-btn");await until(()=>evaluate('!!document.querySelector("dialog[open] .mutashabihat-occ a")'),"related links");screenshot("native-related");
    await click("dialog .mutashabihat-occ a");await until(()=>evaluate('!!document.querySelector(".mushaf-verse-text")'),"related reader");
    await evaluate('(()=>{const e=document.querySelector("#page-input");e.value="604";e.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await until(()=>evaluate('!!document.getElementById("S114V6")'),"last page");await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("حفظ الموضع")).click()');
    return {hits,last:"S114V6"};
  });
  if(process.env.ORACLE_FILE && process.env.BUILD_DIR) await test("all packaged pages and ordered search oracles offline",async()=>{
    const build=process.env.BUILD_DIR;
    const manifest=JSON.parse(fs.readFileSync(path.join(build,"content/manifest.json")));
    const verses=JSON.parse(fs.readFileSync(path.join(build,"content",manifest.sha256+".json"))).verses;
    assert.equal(verses[0].page,1);
    assert.equal(verses[verses.length-1].page,604);
    const counts={pages:0,verses:0,surahHeadings:0};
    for(let start=1;start<=604;start+=25){
      const chunk=verses.filter(v=>v.page>=start && v.page<start+25);
      const result=await evaluate("("+verifyPages.toString()+")("+JSON.stringify(chunk)+",130)");
      for(const key of Object.keys(counts))counts[key]+=result[key];
    }
    assert.deepEqual(counts,{pages:604,verses:6236,surahHeadings:114});
    const worker=fs.readdirSync(path.join(build,"_app/immutable/workers"),{recursive:true}).find(name=>name.endsWith(".js"));
    assert.ok(worker);
    const cases=JSON.parse(fs.readFileSync(process.env.ORACLE_FILE));
    const queries=await evaluate("("+verifyQueries.toString()+")("+JSON.stringify({url:"/_app/immutable/workers/"+worker,cases})+")");
    return {...counts,queries};
  });
  await test("favorites, theme, settings and personal records after termination",async()=>{
    await nav("/radio/");await until(()=>evaluate('!!document.querySelector(".card-like-btn")'),"directory");
    await evaluate('(()=>{const b=document.querySelector(".card-like-btn");if(b.getAttribute("aria-pressed")!=="true")b.click();})()');
    await until(()=>evaluate('document.querySelector(".card-like-btn").getAttribute("aria-pressed")==="true"'),"favorite");
    await nav("/المكتبة/");await until(()=>evaluate('!!document.querySelector(".settings select")'),"settings");
    await evaluate('(()=>{let s=document.querySelector(".settings select");s.value="dark";s.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await until(()=>evaluate('document.documentElement.dataset.theme==="dark"'),"dark appearance");
    await delay(400);screenshot("native-settings-dark");
    shell("am","force-stop",pkg);evaluate=await attach();await ready();
    await until(()=>evaluate('document.documentElement.dataset.theme==="dark" && document.querySelector(".reader-action")?.href.endsWith("#page=604")'),"saved settings and reading position");
    screenshot("native-home-dark");
    await nav("/radio/");await until(()=>evaluate('document.querySelector(".card-like-btn")?.getAttribute("aria-pressed")==="true"'),"persisted favorite");
    shell("input","keyevent","4");await until(()=>evaluate('location.pathname==="/"'),"Android Back");
  });
  await test("foreground service, system media controls, noisy broadcast and activity recreation",async()=>{
    await audio("select",{tracks:[{key:"test-local",mode:"sample",title:"اختبار الصوت",url:"/tone.wav"}]});await phase("playing");
    assert.equal(await evaluate('document.querySelector("audio").paused'),true);
    const checkSession=()=>assert.equal((shell("cmd","media_session","list-sessions").match(/com\.fathaker\.app/g)||[]).length,1);
    checkSession();
    assert.match(shell("dumpsys","activity","services",pkg),/isForeground=true/);
    shell("cmd","statusbar","expand-notifications");
    try {
      await tapSystemMediaAction("Pause");await until(()=>osPhase()==="2","system shade pause");
      await tapSystemMediaAction("Play");await until(()=>osPhase()==="3","system shade resume");
      await delay(450);screenshot("native-media-notification");
    } finally {
      shell("cmd","statusbar","collapse");
    }
    shell("input","keyevent","3");shell("input","keyevent","223");
    try {
      await delay(2500);
      assert.match(shell("dumpsys","power"),/mWakefulness=Asleep/);
      assert.equal(osPhase(),"3");
    } finally {
      shell("input","keyevent","224");shell("wm","dismiss-keyguard");
    }
    await recreateWhilePlaying();
    await until(()=>evaluate('document.querySelector("#bottom-player")?.dataset.key==="test-local"'),"native session reattachment");checkSession();
    shell("su","0","am","broadcast","-a","android.media.AUDIO_BECOMING_NOISY","-p",pkg);await phase("paused");
    await audio("stop");await until(()=>!shell("dumpsys","activity","services",pkg).includes("/.PlaybackService}"),"service cleanup");
  });
  if(process.env.ARTWORK_CHECK==="1") await test("station and fallback artwork in Android media cards",async()=>{
    const covers=[
      ["station-4","/local-media/4-thumb.webp"],
      ["station-8","/local-media/8-thumb.webp"],
      ["missing-file","/local-media/999999-thumb.webp"],
      ["failed-url","https://invalid.invalid/unavailable.webp"],
      ["fallback",""],
      ["restart","/local-media/4-thumb.webp"],
      ["reattach","/local-media/4-thumb.webp"]
    ];
    const fingerprints = new Map();
    for(const [key,artwork] of covers){
      if(key==="restart"){
        await audio("stop");
        await until(()=>!shell("cmd","media_session","list-sessions").includes(pkg),"old session stopped");
      }
      if(key==="reattach") {
        shell("input","keyevent","3");
        await recreateWhilePlaying();
        assert.equal((await audio("snapshot")).key,"restart");
      } else {
        await audio("select",{tracks:[{key,artwork,mode:"sample",title:key,url:"/tone.wav"}]});
      }
      const title=key==="reattach"?"restart":key;
      await phase("playing");
      await until(()=>shell("dumpsys","media_session").includes("description="+title+","),"OS metadata "+key);
      shell("cmd","statusbar","expand-notifications");
      try {
        const bounds = await until(()=>{
          shell("uiautomator","dump","/data/local/tmp/fathaker-shade.xml");
          const ui=shell("cat","/data/local/tmp/fathaker-shade.xml");
          if (!ui.includes('text="'+title+'"')) return false;
          const node=ui.match(/<node\b[^>]*resource-id="com.android.systemui:id\/album_art"[^>]*>/);
          return node?.[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);

        },"System UI artwork "+key);
        // Compare the visible card artwork, excluding the rounded mask and app badge.
        const [x1,y1,x2,y2]=bounds.slice(1).map(Number);
        const raw=execFileSync("adb",["-s",serial,"exec-out","screencap"],{maxBuffer:16000000});
        const width=raw.readUInt32LE(0),height=raw.readUInt32LE(4);
        assert.equal(raw.readUInt32LE(8),1); // RGBA_8888 on the qualification AVD.
        const header=raw.length-width*height*4;
        assert.ok(header===12 || header===16);
        const colors=[];
        for(let row=2;row<=7;row++)for(let col=2;col<=7;col++){
          const x=x1+Math.floor((x2-x1)*col/10),y=y1+Math.floor((y2-y1)*row/10);
          const offset=header+4*(y*width+x);
          colors.push(raw.readUInt32LE(offset));
        }
        assert.ok(new Set(colors).size>1,"empty artwork");
        fingerprints.set(key,colors.join(","));
        screenshot("art-"+key);
      } finally {shell("cmd","statusbar","collapse");}
    }
    assert.equal(fingerprints.get("station-4"),fingerprints.get("restart"));
    assert.equal(fingerprints.get("restart"),fingerprints.get("reattach"));
    assert.equal(new Set(fingerprints.values()).size,3);
    assert.equal(fingerprints.get("missing-file"),fingerprints.get("fallback"));
    assert.equal(fingerprints.get("failed-url"),fingerprints.get("fallback"));
    await audio("stop");
  });
  if(process.env.LOCKSCREEN_CHECK==="1") await test("swipe lock-screen media controls",async()=>{
    const original = shell("locksettings","get-disabled");
    assert.ok(["true","false"].includes(original));
    try {
      await audio("select",{tracks:[{key:"lock-test",mode:"sample",title:"اختبار الصوت",url:"/tone.wav"}]});
      await phase("playing");
      shell("locksettings","set-disabled","false");
      shell("input","keyevent","223");await delay(2000);
      shell("input","keyevent","224");
      await until(()=>/\bshowing=true\b/.test(shell("dumpsys","window","policy")),"visible keyguard");
      await tapSystemMediaAction("Pause");await until(()=>osPhase()==="2","lock-screen pause");
      await tapSystemMediaAction("Play");await until(()=>osPhase()==="3","lock-screen resume");
      screenshot("native-lock-screen");
    } finally {
      shell("input","keyevent","224");shell("wm","dismiss-keyguard");
      shell("locksettings","set-disabled",original);
      await audio("stop");
    }
  });
  if(process.env.FOCUS_PROBE==="1") await test("competing app audio focus",async()=>{
    await audio("select",{tracks:[{key:"focus",mode:"sample",title:"اختبار الصوت",url:"/tone.wav"}]});await phase("playing");
    const probe=await attach("org.example.fathakerprobe");
    await probe("Capacitor.Plugins.QueueProbe.play()");
    await until(async()=>(await probe("Capacitor.Plugins.QueueProbe.snapshot()")).playing,"second UID playing");
    await until(async()=>(await audio("snapshot")).phase!=="playing","first UID interrupted");
    await probe("Capacitor.Plugins.QueueProbe.pause()");evaluate=await attach();await audio("play");await phase("playing");await audio("stop");
  });
  if(process.env.CHECK_PUBLIC_MEDIA==="1") await test("two catalog stations, network loss and retry",async()=>{
    plane(false);await until(()=>evaluate("navigator.onLine"),"online",30000);
    await nav("/radio/");await until(()=>evaluate('!!document.querySelector(".station-card")'),"stations");
    const observations=[];
    for(const id of [4,8]){
      await evaluate('[...document.querySelectorAll(".station-card")].find(c=>c.querySelector("img")?.src.includes("/'+id+'-thumb")).querySelector(".ds-primary").click()');
      await phase("playing");await delay(1100);const s=await audio("snapshot");assert.equal(s.key,"radio-"+id);assert.ok(s.position>0);observations.push({key:s.key,position:s.position});
    }
    await nav("/verses/search/");await phase("playing");screenshot("native-compact-player");
    plane(true);await until(async()=>["paused","failed","interrupted"].includes((await audio("snapshot")).phase),"network interruption",45000);
    plane(false);await until(()=>evaluate("navigator.onLine"),"reconnected",30000);
    await click("#bottom-player .ds-primary");await phase("playing");await audio("stop");return observations;
  });
}finally{
  plane(originalAirplane);shell("input","keyevent","224");shell("wm","dismiss-keyguard");
  for(const socket of sockets)socket.close();
  for(const port of ports)adb("forward","--remove","tcp:"+port);
  if(out)fs.writeFileSync(path.join(out,"android-results.json"),JSON.stringify(report,null,2));
}
if(Object.values(report).some(r=>r.status==="FAIL"))process.exitCode=1;
