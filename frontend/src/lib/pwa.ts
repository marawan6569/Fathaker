import { writable } from "svelte/store";
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
export const installPrompt = writable<InstallPrompt | null>(null);
export const iosInstructions = writable(false);
export function observeInstall() {
  const standalone = matchMedia("(display-mode: standalone)");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const update = () => iosInstructions.set(ios && !standalone.matches && !(navigator as Navigator & {standalone?:boolean}).standalone);
  const capture = (event: Event) => {
    event.preventDefault();
    if (!standalone.matches) installPrompt.set(event as InstallPrompt);
  };
  const installed = () => { installPrompt.set(null); iosInstructions.set(false); };
  update();
  window.addEventListener("beforeinstallprompt", capture);
  window.addEventListener("appinstalled", installed);
  standalone.addEventListener("change", update);
  return () => {
    window.removeEventListener("beforeinstallprompt", capture);
    window.removeEventListener("appinstalled", installed);
    standalone.removeEventListener("change", update);
  };
}
export async function installApp(prompt: InstallPrompt) {
  installPrompt.set(null);
  await prompt.prompt();
  await prompt.userChoice;
}
