import { writable } from "svelte/store";
import { active, preference, read } from "./db";
import { install } from "./install";

export const state = writable({
  ready: false,
  message: "جارٍ فحص المكتبة",
  version: "",
  source: "",
});
let task: AbortController | undefined;
let rerun = false;
let changes: BroadcastChannel | undefined;
export function observeTabs() {
  if (typeof BroadcastChannel === "undefined") return () => {};
  changes = new BroadcastChannel("fathaker-library");
  changes.onmessage = async ({ data }) => {
    if (data === "pause" && (await read("personal", "paused"))) task?.abort();
    await inspect();
  };
  return () => {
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
function message(text: string) {
  state.update((s) => ({ ...s, message: text }));
}
export async function pause() {
  task?.abort();
  await preference("paused", true);
  changes?.postMessage("pause");
  message("التنزيل متوقف");
}
export async function resume() {
  await preference("paused", false);
  if (task) rerun = true;
  else await refresh();
}
async function inspect() {
  const data = await active();
  const ready = !!data && (await shell("check"));
  state.set({
    ready,
    version: data?.manifest.sha256 ?? "",
    source: data?.manifest.source ?? "",
    message: ready ? "جاهزة دون اتصال" : "تحتاج المكتبة إلى تنزيل أو إصلاح",
  });
  return ready;
}
async function prepareShell(signal: AbortSignal) {
  if (import.meta.env.DEV || !navigator.serviceWorker) return;
  const registration = await navigator.serviceWorker.register("/sw.js", {
    updateViaCache: "none",
  });
  if (!navigator.serviceWorker.controller) {
    message("جارٍ تجهيز ملفات التطبيق للاستخدام دون اتصال");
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
  if (task) return;
  const controller = (task = new AbortController());
  try {
    const usable = await inspect();
    const connection = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection;
    if ((await read("personal", "paused")) || connection?.saveData) {
      message(
        usable
          ? "التنزيل متوقف"
          : "التنزيل متوقف · تحتاج المكتبة إلى تنزيل أو إصلاح",
      );
      return;
    }
    if (!navigator.onLine) return;
    const registration = await prepareShell(controller.signal);
    controller.signal.throwIfAborted();
    const before = await read("content", "revision");
    await install(controller.signal, (n, total) =>
      message("تنزيل المكتبة " + Math.floor((n * 100) / total) + "٪"),
    );
    await inspect();
    if (before !== (await read("content", "revision")))
      changes?.postMessage("active");
    // Browsers may throttle update checks. Resume gives a previously paused replacement another opportunity.
    if (!registration)
      message("المحتوى محفوظ · فتح التطبيق دون اتصال غير متاح في هذه البيئة");
    void registration?.update().catch(() => {});
  } catch (error) {
    await inspect().catch(() => {});
    message(controller.signal.aborted ? "التنزيل متوقف" : String(error));
  } finally {
    task = undefined;
    if (rerun) {
      rerun = false;
      void refresh();
    }
  }
}
