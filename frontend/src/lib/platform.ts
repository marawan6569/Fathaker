import type { PlayerState, Track } from "./audio";

export interface NativeAudioPlugin {
  command(options: {action: string; tracks?: Track[]; value?: number}): Promise<Partial<PlayerState>>;
  addListener(event: "state", handler: (state: Partial<PlayerState>) => void): {remove(): Promise<void>};
}
export interface NativeAnalyticsPlugin {
  consent(options: {granted: boolean; chosen: boolean; contract: number; route: string}): Promise<{granted: boolean; saved: boolean}>;
  log(options: {name: string; params: Record<string, string | number>}): Promise<void>;
}
interface NativePlatform {
  getPlatform(): string;
  Plugins: {
    FathakerAudio: NativeAudioPlugin;
    FathakerAnalytics?: NativeAnalyticsPlugin;
    FathakerDevice: {
      library(): Promise<{revision: string}>;
      share(options: {url: string}): Promise<void>;
      systemBars?(options: {dark: boolean}): Promise<void>;
      immersive?(options: {enabled: boolean; dark?: boolean}): Promise<{enabled: boolean}>;
      keyboard?(): Promise<{visible: boolean}>;
      addListener?(event: "keyboard", handler: (state: {visible: boolean}) => void): Promise<{remove(): Promise<void>}> | {remove(): Promise<void>};
    };
  };
}
export function android() {
  if (typeof window === "undefined") return;
  const cap = (window as Window & { Capacitor?: NativePlatform }).Capacitor;
  return cap?.getPlatform?.() === "android" ? cap : undefined;
}
