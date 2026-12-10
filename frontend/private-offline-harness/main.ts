import { mount } from "svelte";
import OfflinePreviewApp from "./OfflinePreviewApp.svelte";

const app = mount(OfflinePreviewApp, {
  target: document.getElementById("app")!,
});

export default app;
