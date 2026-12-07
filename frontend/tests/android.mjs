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
    const id=++seq, timer=setTimeout(()=>{socket.removeEventListener("message",listener);reject(Error("WebView evaluation timeout"));},90000);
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
const phase=value=>until(async()=>(await audio("snapshot")).phase===value,"Media3 "+value,35000);
const plane=value=>shell("cmd","connectivity","airplane-mode",value?"enable":"disable");
const originalAirplane=shell("settings","get","global","airplane_mode_on")==="1";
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
  await test("favorites, theme, settings and personal records after termination",async()=>{
    await nav("/radio/");await until(()=>evaluate('!!document.querySelector(".card-like-btn")'),"directory");
    await evaluate('(()=>{const b=document.querySelector(".card-like-btn");if(b.getAttribute("aria-pressed")!=="true")b.click();})()');
    await until(()=>evaluate('document.querySelector(".card-like-btn").getAttribute("aria-pressed")==="true"'),"favorite");
    await nav("/المكتبة/");await until(()=>evaluate('!!document.querySelector(".settings select")'),"settings");
    await evaluate('(()=>{let s=document.querySelector(".settings select");s.value="dark";s.dispatchEvent(new Event("change",{bubbles:true}));})()');
    screenshot("native-settings-dark");await delay(300);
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
    shell("cmd","statusbar","expand-notifications");await delay(600);screenshot("native-media-notification");shell("cmd","statusbar","collapse");
    shell("input","keyevent","3");shell("input","keyevent","223");await delay(2500);
    shell("input","keyevent","127");await until(()=>/state=PlaybackState \{state=2/.test(shell("dumpsys","media_session")),"screen-off pause");
    shell("input","keyevent","126");await until(()=>/state=PlaybackState \{state=3/.test(shell("dumpsys","media_session")),"screen-off resume");
    shell("input","keyevent","224");shell("wm","dismiss-keyguard");
    const blocks=shell("am","stack","list").split(/\n\s*\n/);
    const task=blocks.find(b=>b.includes(" "+pkg+"/"+pkg+".MainActivity bounds="));
    assert.ok(task && (task.match(/taskId=/g)||[]).length===1);
    const id=task.match(/RootTask id=(\d+)/)[1];shell("am","stack","remove",id);await delay(800);
    assert.match(shell("dumpsys","media_session"),/state=PlaybackState \{state=3/);
    evaluate=await attach();await ready();
    await until(()=>evaluate('document.querySelector("#bottom-player")?.dataset.key==="test-local"'),"native session reattachment");checkSession();
    shell("su","0","am","broadcast","-a","android.media.AUDIO_BECOMING_NOISY","-p",pkg);await phase("paused");
    await audio("stop");await until(()=>!shell("dumpsys","activity","services",pkg).includes("/.PlaybackService}"),"service cleanup");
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
