export type ToastAction = { label: string; run: () => void | Promise<void> };
export const toasts = $state<{ id: number; text: string; kind: "ok" | "error"; action?: ToastAction }[]>([]);
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let n = 0;

// Confirmations use the same verb as the button that caused them ("Save" -> "Saved"). An action (Undo) keeps the toast up longer.
export function toast(text: string, kind: "ok" | "error" = "ok", action?: ToastAction) {
  const id = ++n;
  toasts.push({ id, text, kind, action });
  timers.set(id, setTimeout(() => dismiss(id), kind === "error" ? 7000 : action ? 9000 : 2800));
}
export function holdToast(id: number) {
  const t = timers.get(id);
  if (t) { clearTimeout(t); timers.delete(id); }
}
export function dismiss(id: number) {
  holdToast(id);
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
}
