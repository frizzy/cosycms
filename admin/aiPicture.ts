import { fitWithin, sniffImage, blobUrl } from "../src/images";

/** A picture as a model should get it: the media-store key if it is to go as it is, otherwise scaled down here in the browser (the server can't resize). */
export type Picture = string | { mime: "image/jpeg"; base64: string };

/**
 * Scales a stored picture so its longest side is at most `max` pixels and re-encodes it as JPEG. Pictures that are already small enough, animated,
 * or that this browser can't read go as they are (the server then loads the original). max 0: always as is.
 * shortcut: transparency is flattened onto white, which is fine for describing a picture.
 */
export async function pictureForModel(key: string, max: number): Promise<Picture> {
  if (!max) return key;
  try {
    const res = await fetch(blobUrl(key));
    if (!res.ok) return key;
    const blob = await res.blob(), head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
    if (!sniffImage(head) || sniffImage(head) === "image/gif") return key;
    const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" }), { width, height } = fitWithin(bitmap.width, bitmap.height, max);
    if (width === bitmap.width) { bitmap.close(); return key; }
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d")!; ctx.imageSmoothingQuality = "high"; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height); ctx.drawImage(bitmap, 0, 0, width, height); bitmap.close();
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (!out || out.type !== "image/jpeg") return key;
    const bytes = new Uint8Array(await out.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mime: "image/jpeg", base64: btoa(bin) };
  } catch { return key; }
}
