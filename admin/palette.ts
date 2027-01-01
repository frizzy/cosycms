// Built-in and custom color theme helpers (client-only, stored in localStorage).
export const TOKEN_KEYS = [
  "bg", "nav", "surface", "raised", "ink", "muted",
  "line", "line-strong", "control", "field-hover",
  "accent", "accent-ink", "accent-soft", "nav-on", "accent-text", "select",
] as const;

export type TokenKey = (typeof TOKEN_KEYS)[number];
export type CustomPalette = {
  id: string;
  name: string;
  light: Partial<Record<TokenKey, string>>;
  dark: Partial<Record<TokenKey, string>>;
};

export const BUILTIN_PALETTES = [
  { id: "teal", label: "Teal", swatch: "#2eadd7" },
  { id: "indigo", label: "Indigo", swatch: "#818cf8" },
  { id: "emerald", label: "Emerald", swatch: "#34d399" },
  { id: "amber", label: "Amber", swatch: "#f59e0b" },
  { id: "rose", label: "Rose", swatch: "#fb7185" },
  { id: "graphite", label: "Graphite", swatch: "#94a3b8" },
] as const;

export const SAMPLE_THEME = {
  name: "My Theme",
  light: {
    bg: "#f1f6f7", nav: "#e5eef0", surface: "#ffffff", raised: "#ffffff",
    ink: "#1b2a2f", muted: "#566f78", line: "#d9e5e8", "line-strong": "#bfd1d6",
    control: "#7b949d", "field-hover": "#f7fafb", accent: "#0b6f8b",
    "accent-ink": "#ffffff", "accent-soft": "#e0f0f5", "nav-on": "#d2e8ef",
    "accent-text": "#075770", select: "#bfe3ee",
  },
  dark: {
    bg: "#1e2629", nav: "#192124", surface: "#263237", raised: "#2e3c42",
    ink: "#d4d4d4", muted: "#8ea4ac", line: "#2c3a40", "line-strong": "#3d5057",
    control: "#6a838d", "field-hover": "#2b383e", accent: "#2eadd7",
    "accent-ink": "#0e1d22", "accent-soft": "#1c3842", "nav-on": "#1c3842",
    "accent-text": "#2eadd7", select: "#2f5c6b",
  },
};

const SAFE_COLOR = /^(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([0-9.,%\s/+-]+\))$/;
const ALLOWED = new Set<string>(TOKEN_KEYS);
const LIST_KEY = "custom-palettes";
const slugId = (name: string) => "c-" + (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom");

export function validateCustomPalette(raw: unknown, existingIds: Set<string> = new Set()): CustomPalette {
  if (!raw || typeof raw !== "object") throw new Error("Theme file must be a JSON object.");
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 40) : "Custom";
  const light: Partial<Record<TokenKey, string>> = {};
  const dark: Partial<Record<TokenKey, string>> = {};
  for (const [mode, target] of [["light", light], ["dark", dark]] as const) {
    const src = obj[mode];
    if (!src || typeof src !== "object") continue;
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      if (!ALLOWED.has(k)) continue;
      if (typeof v !== "string" || !SAFE_COLOR.test(v.trim())) {
        throw new Error(`Invalid color value for ${mode}.${k}: "${String(v)}"`);
      }
      target[k as TokenKey] = v.trim();
    }
  }
  if (!Object.keys(light).length && !Object.keys(dark).length) {
    throw new Error("Theme JSON must include at least one valid color under \"light\" or \"dark\".");
  }
  let id = typeof obj.id === "string" && /^c-[a-z0-9-]+$/.test(obj.id) ? obj.id : slugId(name);
  if (existingIds.has(id)) {
    let n = 2;
    while (existingIds.has(`${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }
  return { id, name, light, dark };
}

export function loadCustomPalettes(): CustomPalette[] {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const out: CustomPalette[] = [];
        const seen = new Set<string>();
        for (const item of arr) {
          try { const p = validateCustomPalette(item, seen); seen.add(p.id); out.push(p); } catch { /* skip bad item */ }
        }
        return out;
      }
    }
    // Migrate legacy single custom palette if present.
    const single = localStorage.getItem("custom-palette");
    if (single) {
      const p = validateCustomPalette(JSON.parse(single));
      localStorage.setItem(LIST_KEY, JSON.stringify([p]));
      localStorage.removeItem("custom-palette");
      if (localStorage.getItem("palette") === "custom") localStorage.setItem("palette", p.id);
      return [p];
    }
  } catch { /* storage blocked or invalid */ }
  return [];
}

export function applyCustomPalettesStyle(list: CustomPalette[]) {
  let el = document.getElementById("cosy-custom-palette") as HTMLStyleElement | null;
  if (!list.length) { el?.remove(); return; }
  if (!el) {
    el = document.createElement("style");
    el.id = "cosy-custom-palette";
    document.head.appendChild(el);
  }
  const blocks: string[] = [];
  for (const p of list) {
    const decls: string[] = [];
    for (const k of TOKEN_KEYS) {
      const l = p.light[k], d = p.dark[k];
      if (l && d) decls.push(`  --${k}: light-dark(${l}, ${d});`);
      else if (l || d) decls.push(`  --${k}: ${l ?? d};`);
    }
    const glow = p.dark.accent ?? p.light.accent;
    if (glow) decls.push(`  --glow: light-dark(transparent, color-mix(in srgb, ${glow} 38%, transparent));`);
    blocks.push(`:root[data-palette="${p.id}"] {\n${decls.join("\n")}\n}`);
  }
  el.textContent = blocks.join("\n");
}

export function saveCustomPalettes(list: CustomPalette[]) {
  applyCustomPalettesStyle(list);
  try {
    if (list.length) localStorage.setItem(LIST_KEY, JSON.stringify(list));
    else localStorage.removeItem(LIST_KEY);
  } catch { /* storage blocked */ }
}

export function selectPalette(id: string) {
  if (id === "teal") delete document.documentElement.dataset.palette;
  else document.documentElement.dataset.palette = id;
  try {
    if (id === "teal") localStorage.removeItem("palette");
    else localStorage.setItem("palette", id);
  } catch { /* storage blocked */ }
}

export function downloadSampleTheme() {
  const blob = new Blob([JSON.stringify(SAMPLE_THEME, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "cosy-theme-sample.json";
  a.click();
  URL.revokeObjectURL(url);
}
