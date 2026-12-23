import { android } from "./platform";
import { AndroidAudioController } from "./nativeAudio";
import {readable,writable} from "svelte/store";
import { AudioController,idle,type PlayerState,type Track } from "./audio";
export const playback=writable<PlayerState>({...idle});
type Controller = Pick<AudioController, "select" | "toggle" | "stop" | "volume" | "mute" | "seek" | "next" | "previous" | "dispose">;
let engine: Controller | undefined;
let media: HTMLAudioElement | undefined;
/** Seconds the current source has played. Null in the app, where the player is not on this page. */
export const mediaTime=()=>media?.currentTime ?? null;
export const phaseLabel: Record<PlayerState["phase"],string>={idle:"",loading:"جارٍ الاتصال",playing:"قيد التشغيل",paused:"متوقف مؤقتاً",buffering:"جارٍ تحميل الصوت",interrupted:"انقطع التشغيل",failed:"تعذر التشغيل",ended:"انتهى التسجيل"};
export function attach(element:HTMLAudioElement){
  const native = android();
  if (native) {
    const controller = new AndroidAudioController(native.Plugins.FathakerAudio, playback.set);
    engine = controller;
    return () => { controller.dispose(); engine = undefined; };
  }
  media=element;
  const session=navigator.mediaSession;
  const actions:MediaSessionAction[]=[];
  let previousKey:string|undefined;
  const handle=(action:MediaSessionAction,handler:MediaSessionActionHandler|null)=>{
    try{session?.setActionHandler(action,handler);if(!actions.includes(action))actions.push(action);}catch{/* Unsupported action on this browser. */}
  };
  const update=(s:PlayerState)=>{
    playback.set(s);
    if(!session)return;
    if(s.key!==previousKey){
      previousKey=s.key;
      if(typeof MediaMetadata!=="undefined")session.metadata=s.key?new MediaMetadata({title:s.title,album:"فذكر",artwork:[{src:s.artwork||"/brand/apple-touch-icon.png"}]}):null;
      handle("seekto",s.mode==="recording"?(e)=>web.seek(e.seekTime??0):null);
      try{session.setPositionState?.();}catch{/* Optional API. */}
    }
    session.playbackState=!s.key?"none":s.playing?"playing":"paused";
    if(s.mode==="recording" && s.duration && s.position<=s.duration){
      try{session.setPositionState?.({duration:s.duration,position:s.position,playbackRate:1});}catch{/* A changing duration may invalidate a position sample. */}
    }
  };
  const web=new AudioController(element,update,()=>navigator.onLine,location.origin);
  engine=web;
  handle("play",()=>web.resume());handle("pause",()=>web.pause());handle("stop",()=>engine?.stop());
  const changed=()=>web.connectivity();
  window.addEventListener("online",changed);window.addEventListener("offline",changed);
  return ()=>{window.removeEventListener("online",changed);window.removeEventListener("offline",changed);
    engine?.dispose();engine=undefined;for(const action of actions)handle(action,null);};
}
export const play=(tracks:Track[])=>engine?.select(tracks);
export const toggle=()=>engine?.toggle();
export const testTone=()=>play([{key:"tone",mode:"sample",title:"نغمة تجريبية",url:"/tone.wav"}]);
export const stop=()=>engine?.stop();
export const volume=(v:number)=>engine?.volume(v);
export const mute=()=>engine?.mute();
export const seek=(v:number)=>engine?.seek(v);
export const nextTrack=()=>engine?.next();
export const previousTrack=()=>engine?.previous();

export const hasPlayIntent=(s:PlayerState)=>["playing","buffering","loading"].includes(s.phase);

export const connected = readable(true, set => {
  if (typeof window === "undefined") return;
  const update = () => set(navigator.onLine);
  update();
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
});
