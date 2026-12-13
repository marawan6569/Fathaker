import { android } from "./platform";
import { writable } from "svelte/store";
import { active, preference, read } from "./db";
import { install } from "./install";
import {
  IS_V2_PRODUCT,
  observeV2Tabs,
  pauseV2,
  refreshV2,
  resumeV2,
  v2InstallState,
} from "./v2/runtime";
import type { InstallLifecycleState, InstallerSnapshot } from "./v2/installer";

type Phase = "preparing" | "downloading" | "paused" | "waiting" | "storage" | "interrupted" | "ready" | "update" | "recovery";

function mapV2Phase(s: InstallerSnapshot): Phase {
  const st: InstallLifecycleState = s.state;
  if (s.readyOffline || st === "ready_offline" || st === "atomically_activated") return "ready";
  if (st === "downloading_packs") return "downloading";
  if (st === "paused") return "paused";
  if (st === "insufficient_storage") return "storage";
  if (st === "interrupted") return "interrupted";
  if (st === "update_available") return "update";
  if (st === "verification_failed" || st === "incompatible_release") return "recovery";
  return "preparing";
}

export const state = writable({
  phase: "preparing" as Phase,
  progress: 0,
  ready: false,
  message: "جارٍ فحص المكتبة",
  version: "",
  source: "",
});

if (IS_V2_PRODUCT) {
  v2InstallState.subscribe((snap) => {
    state.set({
      phase: mapV2Phase(snap),
      progress: snap.progressPercent ?? (snap.readyOffline ? 100 : 0),
      ready: snap.readyOffline,
      message: snap.messageArabic,
      version: snap.activeReleaseId ?? "",
      source: snap.publicationMode ?? "",
    });
  });
}

let task: AbortController | undefined;
let rerun = false;
let changes: BroadcastChannel | undefined;
export function observeTabs() {
  if (IS_V2_PRODUCT) return observeV2Tabs();
  const progress = (event: MessageEvent) => {
    if (event.data?.kind !== "install-progress" || !task || task.signal.aborted) return;
    const percent = event.data.percent;
    state.update(s => s.ready ? s : { ...s, phase:"downloading", progress:percent,
      message:"تنزيل ملفات التطبيق " + percent + "٪" });
  };
  if (!android()) navigator.serviceWorker?.addEventListener("message",progress);
  const cleanup = () => navigator.serviceWorker?.removeEventListener("message",progress);
  if (typeof BroadcastChannel === "undefined") return cleanup;
  changes = new BroadcastChannel("fathaker-library");
  changes.onmessage = async ({ data }) => {
    if (data === "pause" && (await read("personal", "paused"))) {
      task?.abort();
      await inspect();
      message("paused", "التنزيل متوقف");
    } else if (data === "resume") {
      if (!task) void refresh();
    } else await inspect();
  };
  return () => {
    cleanup();
    changes?.close();
    changes = undefined;
  };
}
async function shell(operation: string) {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return false;
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const finish = (value: boolean) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), 30000);
    channel.port1.onmessage = (e) => finish(e.data === true);
    worker.postMessage(operation, [channel.port2]);
  });
}
function message(phase: Phase, text: string, progress = 0) {
  state.update((s) => ({ ...s, phase, progress, message: text }));
}
export async function pause() {
  if (IS_V2_PRODUCT) {
    await pauseV2();
    return;
  }
  task?.abort();
  await preference("paused", true);
  changes?.postMessage("pause");
  message("paused", "التنزيل متوقف");
}
export async function resume() {
  if (IS_V2_PRODUCT) {
    await resumeV2();
    return;
  }
  message("preparing", "جارٍ فحص المكتبة");
  await preference("paused", false);
  changes?.postMessage("resume");
  if (task) rerun = true;
  else await refresh();
}
async function inspect() {
  const data = await active();
  const native = android();
  const ready = !!data && (native
    ? (await native.Plugins.FathakerDevice.library()).revision === data.manifest.sha256
    : await shell("check"));
  state.set({
    ready,
    phase: ready ? "ready" : data ? "recovery" : "preparing",
    progress: ready ? 100 : 0,
    version: data?.manifest.sha256 ?? "",
    source: data?.manifest.source ?? "",
    message: ready ? "جاهزة دون اتصال" : data ? "تحتاج المكتبة إلى إصلاح" : "جارٍ تجهيز المكتبة",
  });
  return ready;
}
async function prepareShell(signal: AbortSignal) {
  if (import.meta.env.DEV || !navigator.serviceWorker) return;
  const registration = await navigator.serviceWorker.register("/sw.js", {
    updateViaCache: "none",
  });
  if (!navigator.serviceWorker.controller) {
    message("preparing", "جارٍ تجهيز ملفات التطبيق للاستخدام دون اتصال");
    await new Promise<void>((resolve, reject) => {
      const events = new AbortController();
      const options = { signal: events.signal };
      const finish = (error?: Error) => {
        events.abort();
        error ? reject(error) : resolve();
      };
      const watch = () => {
        if (signal.aborted) return finish(new Error("التنزيل متوقف"));
        if (navigator.serviceWorker.controller) return finish();
        const worker = registration.active ?? registration.waiting ?? registration.installing;
        if (!worker || worker.state === "redundant")
          return finish(new Error("تعذر تثبيت ملفات التطبيق. تحقق من الاتصال ثم استأنف التنزيل."));
        if (worker.state === "activated") worker.postMessage("claim");
        worker.addEventListener("statechange", watch, options);
      };
      signal.addEventListener("abort", watch, options);
      navigator.serviceWorker.addEventListener("controllerchange", watch, options);
      watch();
    });
  }
  if (!(await shell("check")) && !(await shell("repair")))
    throw Error("تعذر تأكيد ملفات التطبيق");
  return registration;
}
export async function refresh() {
  if (IS_V2_PRODUCT) {
    await refreshV2();
    return;
  }
  if (task) return;
  const controller = (task = new AbortController());
  try {
    const usable = await inspect();
    const connection = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    const native = !!android();
    if (await read("personal", "paused")) {
      message("paused", "التنزيل متوقف");
      return;
    }
    if (!native && (!navigator.onLine || connection?.saveData)) {
      if (!usable && !(await read("content","revision"))) message("waiting","بانتظار اتصال مناسب");
      return;
    }
    const registration = native ? undefined : await prepareShell(controller.signal);
    if (controller.signal.aborted) throw new DOMException("Paused","AbortError");
    const before = await read("content", "revision");
    await install(controller.signal, (n, total) =>
      message(n === 0 && before ? "update" : "downloading", (before ? "تحديث المكتبة " : "تنزيل المكتبة ") + Math.floor((n * 100) / total) + "٪", (n * 100) / total),
    );
    await inspect();
    if (before !== (await read("content", "revision")))
      changes?.postMessage("active");
    // Browsers may throttle update checks. Resume gives a previously paused replacement another opportunity.
    if (!native && !registration)
      message("recovery", "المحتوى محفوظ · فتح التطبيق دون اتصال غير متاح في هذه البيئة");
    if (registration) {
      const waiting = () => {
        if (registration.waiting) message("update", "يتوفر تحديث للتطبيق · أغلق تبويبات فذكر ثم افتحه مجددًا");
      };
      waiting();
      registration.onupdatefound = () => registration.installing?.addEventListener("statechange", waiting);
      void registration.update().catch(() => {});
    }
  } catch (error) {
    await inspect().catch(() => {});
    if (controller.signal.aborted) message("paused","التنزيل متوقف");
    else if (error instanceof DOMException && error.name === "QuotaExceededError")
      message("storage", "المساحة غير كافية · حرّر مساحة ثم أعد المحاولة");
    else message(error instanceof TypeError ? "interrupted" : "recovery",
      error instanceof TypeError ? "انقطع تنزيل المكتبة" : "تعذّر إكمال التحقق · تحتاج المكتبة إلى إصلاح");
  } finally {
    task = undefined;
    if (rerun) {
      rerun = false;
      void refresh();
    }
  }
}
