import { mount } from "svelte";
import { applyCustomPalettesStyle, loadCustomPalettes } from "./palette";
import App from "./App.svelte";
try {
  const t = localStorage.getItem("theme");
  if (t) document.documentElement.dataset.theme = t;
  const p = localStorage.getItem("palette");
  if (p && p !== "teal") document.documentElement.dataset.palette = p;
} catch { /* storage blocked */ }
applyCustomPalettesStyle(loadCustomPalettes());
mount(App, { target: document.getElementById("app")! });
