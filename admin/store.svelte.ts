import { untrack } from "svelte";
import { api, hooks, type Counts, type DeployStatus, type Locales, type TargetInfo, type TemplateAction, type Me, type SetupInfo } from "./api";
import type { Collection } from "../src/fields";
import type { BlockDef } from "../src/blocks";
import type { TemplateDef } from "../src/templates";

// `dirty` is set by whichever editor is open; the router asks before navigating away from unsaved work.
export const store = $state<{ collections: Collection[]; blocks: BlockDef[]; templates: TemplateDef[]; loaded: boolean; error: string; dirty: boolean; zoom?: { src: string; alt: string }; me?: Me | null; signIn?: number; setup?: SetupInfo; unread?: number; pulse?: string; siteUrl?: string; previewUrl?: string; preview?: boolean; previewBundle?: boolean; sitePreviewEnabled?: boolean; deploy?: boolean; auto?: boolean; deployStatus?: DeployStatus; targets?: { live: TargetInfo; preview: TargetInfo }; locales?: Locales; listLocale?: string; listFilter?: { collection: string; filter: string }; counts: Counts; recipes: TemplateAction[]; aiActions: { id: string; label: string; collections: string[]; page: boolean; picture: boolean }[]; aiTranslate: string | null; aiChat: boolean; aiImageSize: number; pageContext?: () => string; pageImage?: () => string | undefined; pageSlug?: () => string; pageVars?: () => Record<string, unknown>; people: Record<string, { name?: string | null; avatar?: string | null }>; discardDraft?: () => void }>({ collections: [], blocks: [], templates: [], loaded: false, error: "", dirty: false, counts: {}, recipes: [], aiActions: [], aiTranslate: null, aiChat: false, aiImageSize: 1024, people: {} });
export function resetSession() {
  store.me = null;
  store.collections = [];
  store.blocks = [];
  store.templates = [];
  store.loaded = false;
  store.error = "";
  store.dirty = false;
  store.discardDraft = undefined;
  store.zoom = undefined;
  store.setup = undefined;
  store.signIn = undefined;
  store.unread = undefined;
  store.pulse = undefined;
  store.deployStatus = undefined;
  store.counts = {};
  store.people = {};
}
hooks.unauthorized = resetSession;

export async function refreshCollections() {
  try { [store.collections, store.blocks, store.templates] = await Promise.all([api.collections(), api.blocks(), api.templates()]); store.error = ""; }
  catch (e) { store.error = (e as Error).message; }
  api.aiActions().then((a) => ({ recipes: store.recipes, actions: store.aiActions, translate: store.aiTranslate, chat: store.aiChat, imageSize: store.aiImageSize } = a), () => {});
  api.locales().then((l) => (store.locales = l), () => {});
  api.siteUrl().then((r) => { ({ url: store.siteUrl, previewUrl: store.previewUrl, preview: store.preview, previewBundle: store.previewBundle, sitePreviewEnabled: store.sitePreviewEnabled, deploy: store.deploy, auto: store.auto, targets: store.targets } = r); refreshDeployStatus(); }, () => {});
  store.loaded = true;
}

/** What the topbar Deploy button shows: a deploy or site build in progress, or an unread failure. */
export const refreshDeployStatus = () => (store.deploy || store.preview ? api.deployStatus().then((s) => { store.deployStatus = s; }, () => {}) : Promise.resolve());
export const isDeployBusy = (s?: DeployStatus) => s?.state === "building" || s?.state === "deploying";
/** Where a deploy is going, for status text: "owner/repo (branch main)" or "the build hook on api.netlify.com". */
export const deployTargetText = (d?: Pick<DeployStatus, "method" | "repo" | "branch" | "host">) =>
  d?.method === "github" ? `${d.repo ?? "GitHub"}${d.branch ? ` (branch ${d.branch})` : ""}`
  : d?.method === "hook" ? `the build hook${d.host ? ` on ${d.host}` : ""}` : "";
/** The topbar Deploy button's label while something is running or failed. */
export const deployLabel = (d?: DeployStatus) =>
  d?.state === "building" ? "GitHub Actions building…"
  : d?.state === "deploying" ? (d.method === "github" ? "Sending to GitHub…" : d.method === "hook" ? "Calling build hook…" : "Deploying…")
  : d?.state === "failed" ? "Deploy failed" : "Deploy";

/** Sidebar badges: entries per collection that are drafts or have unpublished edits. */
export const refreshCounts = () => api.counts().then((c) => (store.counts = c), () => {});

/** Names and pictures of everyone, for showing who did what. */
export const refreshPeople = () => api.directory().then((l) => (store.people = Object.fromEntries(l.map((p) => [p.email.toLowerCase(), p]))), () => {});

/** The bell's count: notifications nobody has opened yet. */
export const refreshUnread = () => api.notices().then((r) => (store.unread = r.unread), () => {});
/** The light check the open admin repeats: updates the bell, and `store.pulse` changes when a review is asked, answered or approved. */
export const poll = () => api.pulse().then(async (r) => {
  const more = r.unread > (store.unread ?? r.unread);
  store.unread = r.unread; store.pulse = r.reviews;
  refreshDeployStatus();
  if (more && alertsOn() && document.hidden) { // desktop alert for the newest unread one, only when the tab isn't in front
    const n = (await api.notices().catch(() => null))?.items.find((x) => !x.readAt);
    if (n) { const a = new Notification(n.title, { body: n.body ?? undefined, tag: n.id }); a.onclick = () => { focus(); location.hash = "#/notifications"; a.close(); }; }
  }
}, () => {});
/** Desktop alerts are a per-browser choice: allowed by the browser and switched on here. */
export const alertsOn = () => typeof Notification !== "undefined" && Notification.permission === "granted" && localStorage.getItem("cosy.alerts") === "1";

// The setup checklist (owners): looked at again whenever the person moves around, until everything needed is done.
export async function refreshSetup(force = false) {
  // untrack: App calls this inside an effect, and reading store.setup there would re-run the effect each time it is set
  if (untrack(() => store.me?.role !== "owner" || (store.setup?.complete && !force))) return;
  try { store.setup = await api.setupStatus(); } catch { /* the checklist is a nicety */ }
}
