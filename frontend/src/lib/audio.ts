export type Phase = "idle" | "loading" | "playing" | "paused" | "buffering" | "interrupted" | "ended" | "failed";
export type Track = { key:string; title:string; url?:string; mode:"live"|"recording"|"sample"; artwork?:string };
export type PlayerState = {
  key:string; title:string; mode:Track["mode"]|null; artwork?:string;
  phase:Phase; playing:boolean; volume:number; position:number; duration:number|null;
  availability:"available"|"offline"|"missing"|"unknown"; error:string;
  queueIndex?:number; queueLength?:number; hasNext?:boolean; hasPrevious?:boolean;
};
export const idle: PlayerState = { key:"",title:"",mode:null,phase:"idle",playing:false,volume:.8,position:0,duration:null,availability:"unknown",error:"" };
export interface Transport extends Pick<HTMLAudioElement,"src"|"currentSrc"|"currentTime"|"duration"|"readyState"|"paused"|"ended"|"error"|"volume"|"loop"|"play"|"pause"|"load"|"removeAttribute"|"addEventListener"|"removeEventListener"> {}

export class AudioController {
  private state:PlayerState={...idle};
  private tracks:Track[]=[];
  private index=0;
  private sequence=0;
  private since=0;
  private intent=false;
  private priorVolume=.8;
  private deadline:ReturnType<typeof setTimeout>|undefined;
  private events=["playing","waiting","stalled","pause","ended","error","timeupdate","durationchange","volumechange"];
  private get track(){return this.tracks[this.index]}
  private media:Transport;
  private publish:(s:PlayerState)=>void;
  private online:()=>boolean;
  private base:string;
  constructor(media:Transport, publish:(s:PlayerState)=>void, online:()=>boolean, base:string){
    this.media=media;
    this.publish=publish;
    this.online=online;
    this.base=base;
    media.volume=this.state.volume;
    for(const event of this.events) media.addEventListener(event,this.receive);
  }
  private update(change:Partial<PlayerState>){
    this.state={...this.state,...change};
    this.state.playing=this.state.phase==="playing";
    this.publish(this.state);
  }
  private clearTimer(){clearTimeout(this.deadline);this.deadline=undefined;}
  private waitForAudio(){
    this.clearTimer();
    const id=this.sequence;
    this.deadline=setTimeout(()=>{if(id===this.sequence && this.intent)this.interrupt("تأخر وصول الصوت");},25000);
  }
  private release(){
    ++this.sequence;
    this.clearTimer();
    this.intent=false;
    this.media.pause();
    this.media.removeAttribute("src");
    this.media.load();
  }
  private interrupt(reason:string){
    this.release();
    this.update({phase:"interrupted",availability:this.online()?"unknown":"offline",error:reason});
  }
  connectivity(){
    if(!this.track || this.track.mode==="sample" || !this.track.url) return;
    if(!this.online()){
      if(this.intent) this.interrupt("يتطلب هذا الصوت اتصالاً بالإنترنت");
      else this.update({availability:"offline"});
    } else if(this.state.availability==="offline") this.update({availability:"available",error:""});
  }
  private receive=(event:Event)=>{
    if(event.type==="volumechange"){this.update({volume:this.media.volume});return;}
    const t=this.track;
    if(!t?.url || event.timeStamp < this.since || this.media.currentSrc!==new URL(t.url,this.base).href) return;
    switch(event.type){
      case "playing":
        if(this.intent && !this.media.paused && this.media.readyState>=2){this.clearTimer();this.update({phase:"playing",availability:"available",error:""});}
        break;
      case "waiting": case "stalled":
        if(this.intent && !this.media.paused && this.media.readyState<3){this.update({phase:"buffering"});this.waitForAudio();}
        break;
      case "pause":
        if(this.intent && this.media.paused && !this.media.ended && this.state.phase!=="loading"){
          this.intent=false;this.clearTimer();this.update({phase:"interrupted"});
        }
        break;
      case "error":
        if(this.media.error && this.intent)this.failure();
        break;
      case "ended":
        if(!this.intent || !this.media.ended) return;
        if(t.mode==="live"){this.interrupt("انقطع البث");return;}
        this.clearTimer();this.intent=false;
        if(this.index+1<this.tracks.length){this.index++;void this.start();}else this.update({phase:"ended"});
        break;
      case "durationchange": case "timeupdate":
        if(t.mode==="recording")this.update({position:this.media.currentTime,duration:Number.isFinite(this.media.duration)?this.media.duration:null});
    }
  };
  private failure(){
    this.clearTimer();this.intent=false;
    this.update({phase:"failed",availability:this.online()?"unknown":"offline",error:this.online()?"تعذر تشغيل المصدر المحدد":"يتطلب هذا الصوت اتصالاً بالإنترنت"});
  }
  select(tracks:Track[]){
    if(!tracks.length) return;
    if(tracks.length===1 && this.track?.key===tracks[0].key){this.toggle();return;}
    this.tracks=tracks;this.index=0;void this.start();
  }
  private async start(resume=false){
    const t=this.track;
    if(!t) return;
    const position=resume && t.mode==="recording"?this.state.position:0;
    if(!resume)this.release();
    const id=++this.sequence;
    this.since=performance.now();
    this.update({key:t.key,title:t.title,artwork:t.artwork,mode:t.mode,phase:"loading",availability:"unknown",error:"",position,duration:resume?this.state.duration:null});
    if(!t.url){this.update({phase:"failed",availability:"missing",error:"لا يوجد مصدر صوتي لهذا التسجيل"});return;}
    if(t.mode!=="sample"&&!this.online()){this.interrupt("يتطلب هذا الصوت اتصالاً بالإنترنت");return;}
    this.intent=true;
    this.media.loop=t.mode==="sample";
    const url=new URL(t.url,this.base).href;
    if(!resume || t.mode==="live" || this.media.src!==url || this.media.error){
      this.media.src=url;
      if(position>0)this.media.currentTime=position;
    }
    this.waitForAudio();
    try {await this.media.play();} catch {if(id===this.sequence && this.intent)this.failure();}
  }
  resume(){
    if(!this.track || this.intent)return;
    void this.start(this.state.phase!=="ended");
  }
  pause(){
    if(!this.track)return;
    ++this.sequence;this.intent=false;this.clearTimer();this.media.pause();
    this.update({phase:"paused"});
  }
  toggle(){if(this.intent)this.pause();else this.resume();}
  volume(value:number){if(Number.isFinite(value))this.media.volume=Math.max(0,Math.min(1,value));}
  mute(){if(this.media.volume){this.priorVolume=this.media.volume;this.volume(0);}else this.volume(this.priorVolume);}
  seek(value:number){if(this.track?.mode==="recording" && this.state.duration && Number.isFinite(value))this.media.currentTime=Math.max(0,Math.min(value,this.state.duration));}
  next(){if(this.index+1<this.tracks.length){this.index++;void this.start();}}
  previous(){if(this.index>0){this.index--;void this.start();}else if(this.track){this.seek(0);}}
  stop(){this.release();this.tracks=[];this.index=0;this.update({...idle,artwork:undefined,volume:this.media.volume});}
  dispose(){for(const event of this.events)this.media.removeEventListener(event,this.receive);this.stop();}
}
