import { api, hooks, type Counts, type Locales, type Me } from "./api";
import type { Collection } from "../src/fields";
import type { BlockDef } from "../src/blocks";
import type { TemplateDef } from "../src/templates";

// `dirty` is set by whichever editor is open; the router asks before navigating away from unsaved work.
export const store = $state<{ collections: Collection[]; blocks: BlockDef[]; templates: TemplateDef[]; loaded: boolean; error: string; dirty: boolean; zoom?: { src: string; alt: string }; me?: Me | null; signIn?: number; unread?: number; siteUrl?: string; previewUrl?: string; preview?: boolean; deploy?: boolean; auto?: boolean; locales?: Locales; listLocale?: string; counts: Counts; aiActions: { id: string; label: string; collections: string[]; page: boolean; picture: boolean }[]; aiTranslate: string | null; aiAlt: boolean; aiChat: boolean; aiImageSize: number; pageContext?: () => string; pageImage?: () => string | undefined; people: Record<string, { name?: string | null; avatar?: string | null }>; discardDraft?: () => void }>({ collections: [], blocks: [], templates: [], loaded: false, error: "", dirty: false, counts: {}, aiActions: [], aiTranslate: null, aiAlt: false, aiChat: false, aiImageSize: 1024, people: {} });
hooks.unauthorized = () => { store.me = null; };

export async function refreshCollections() {
  try { [store.collections, store.blocks, store.templates] = await Promise.all([api.collections(), api.blocks(), api.templates()]); store.error = ""; }
  catch (e) { store.error = (e as Error).message; }
  api.aiActions().then((a) => ({ actions: store.aiActions, translate: store.aiTranslate, alt: store.aiAlt, chat: store.aiChat, imageSize: store.aiImageSize } = a), () => {});
  api.locales().then((l) => (store.locales = l), () => {});
  api.siteUrl().then((r) => ({ url: store.siteUrl, previewUrl: store.previewUrl, preview: store.preview, deploy: store.deploy, auto: store.auto } = r), () => {});
  store.loaded = true;
}

/** Sidebar badges: entries per collection that are drafts or have unpublished edits. */
export const refreshCounts = () => api.counts().then((c) => (store.counts = c), () => {});

/** Names and pictures of everyone, for showing who did what. */
export const refreshPeople = () => api.directory().then((l) => (store.people = Object.fromEntries(l.map((p) => [p.email.toLowerCase(), p]))), () => {});

/** The bell's count: notifications nobody has opened yet. */
export const refreshUnread = () => api.notices().then((r) => (store.unread = r.unread), () => {});
