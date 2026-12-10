import { mount } from "svelte";
import PreviewApp from "./PreviewApp.svelte";

const target = document.getElementById("app");
if (target) {
  mount(PreviewApp, { target });
}
