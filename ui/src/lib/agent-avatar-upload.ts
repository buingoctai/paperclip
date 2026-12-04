import { MAX_AGENT_AVATAR_BYTES } from "@paperclipai/shared";

const SUPPORTED_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_DIMENSION = 512;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

function approximateDecodedBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

async function downscaleToBase64(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not decode image file"));
      image.src = objectUrl;
    });
    const scale = Math.min(1, MAX_DIMENSION / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || MAX_DIMENSION) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || MAX_DIMENSION) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(img, 0, 0, width, height);

    const pngBase64 = dataUrlToBase64(canvas.toDataURL("image/png"));
    if (approximateDecodedBytes(pngBase64) <= MAX_AGENT_AVATAR_BYTES) {
      return pngBase64;
    }
    for (const quality of [0.9, 0.8, 0.7]) {
      const webpBase64 = dataUrlToBase64(canvas.toDataURL("image/webp", quality));
      if (approximateDecodedBytes(webpBase64) <= MAX_AGENT_AVATAR_BYTES) {
        return webpBase64;
      }
    }
    throw new Error("Image is too large even after resizing. Choose a smaller PNG, JPEG, or WebP.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Converts a user-selected PNG, JPEG, or WebP file into a base64 payload
 * within the server's `MAX_AGENT_AVATAR_BYTES` limit.
 */
export async function readAgentAvatarBase64(file: File): Promise<string> {
  if (!SUPPORTED_MIME_TYPES.has(file.type)) {
    throw new Error("Use a PNG, JPEG, or WebP image");
  }
  const buffer = new Uint8Array(await file.arrayBuffer());
  if (buffer.byteLength > 0 && buffer.byteLength <= MAX_AGENT_AVATAR_BYTES) {
    return bytesToBase64(buffer);
  }
  return downscaleToBase64(file);
}
