import { useEffect } from "react";

const STORAGE_PREFIX = "paperclip.orgLogoAccent.v1:";
const memoryCache = new Map<string, string | null>();
const HUE_BUCKETS = 24;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/**
 * Extracts a single clamped, high-signal accent color from RGBA pixels.
 * Returns null for grayscale/monochrome/empty logos so Paperclip keeps its
 * default neutral tokens.
 */
export function extractAccentFromRgbaPixels(pixels: Uint8ClampedArray): string | null {
  const bucketWeights = new Float64Array(HUE_BUCKETS);
  const bucketHueSum = new Float64Array(HUE_BUCKETS);
  const bucketSatSum = new Float64Array(HUE_BUCKETS);
  let totalChromaticWeight = 0;

  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const a = pixels[i + 3]!;
    if (a < 128) continue;
    const r = pixels[i]!;
    const g = pixels[i + 1]!;
    const b = pixels[i + 2]!;
    const [h, s, l] = rgbToHsl(r, g, b);
    // Skip near-white, near-black, and low-saturation grayscale pixels.
    if (s < 0.18 || l < 0.12 || l > 0.9) continue;

    const alphaWeight = a / 255;
    const weight = alphaWeight * s * (1 - Math.abs(l - 0.5) * 1.1);
    if (weight <= 0) continue;

    const bucket = Math.floor(((h % 360) + 360) % 360 / (360 / HUE_BUCKETS)) % HUE_BUCKETS;
    bucketWeights[bucket] += weight;
    bucketHueSum[bucket] += h * weight;
    bucketSatSum[bucket] += s * weight;
    totalChromaticWeight += weight;
  }

  if (totalChromaticWeight <= 0) return null;

  let bestBucket = 0;
  for (let i = 1; i < HUE_BUCKETS; i++) {
    if (bucketWeights[i]! > bucketWeights[bestBucket]!) bestBucket = i;
  }
  const bestWeight = bucketWeights[bestBucket]!;
  if (bestWeight <= 0) return null;

  const avgHue = Math.round(bucketHueSum[bestBucket]! / bestWeight) % 360;
  const avgSat = bucketSatSum[bestBucket]! / bestWeight;
  // Clamp saturation and lightness so the accent stays vibrant and readable
  // across both light and dark surfaces without breaking contrast.
  const clampedSat = Math.round(Math.min(72, Math.max(50, avgSat * 100)));
  const clampedLightness = 46;
  return `hsl(${avgHue} ${clampedSat}% ${clampedLightness}%)`;
}

function readCachedAccent(logoUrl: string): string | null | undefined {
  if (memoryCache.has(logoUrl)) return memoryCache.get(logoUrl);
  try {
    const stored = window.localStorage.getItem(`${STORAGE_PREFIX}${logoUrl}`);
    if (stored === null) return undefined;
    const value = stored === "" ? null : stored;
    memoryCache.set(logoUrl, value);
    return value;
  } catch {
    return undefined;
  }
}

function writeCachedAccent(logoUrl: string, accent: string | null) {
  memoryCache.set(logoUrl, accent);
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${logoUrl}`, accent ?? "");
  } catch {
    // Ignore storage quota/availability errors.
  }
}

export async function extractOrgLogoAccent(logoUrl: string): Promise<string | null> {
  const cached = readCachedAccent(logoUrl);
  if (cached !== undefined) return cached;

  if (typeof Image === "undefined" || typeof document === "undefined") return null;

  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const size = 32;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const imageData = ctx.getImageData(0, 0, size, size);
        const accent = extractAccentFromRgbaPixels(imageData.data);
        writeCachedAccent(logoUrl, accent);
        resolve(accent);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = logoUrl;
  });
}

function applyOrgAccentToDocument(accent: string | null) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (accent) {
    root.style.setProperty("--org-accent", accent);
    root.dataset.orgBranded = "true";
  } else {
    root.style.removeProperty("--org-accent");
    delete root.dataset.orgBranded;
  }
}

/**
 * Extracts a safe brand accent color from the active organization's logo and
 * exposes it via `--org-accent` without mutating `--primary`.
 */
export function useOrgLogoAccent(logoUrl: string | null | undefined) {
  useEffect(() => {
    if (!logoUrl) {
      applyOrgAccentToDocument(null);
      return;
    }
    let cancelled = false;
    void extractOrgLogoAccent(logoUrl).then((accent) => {
      if (!cancelled) applyOrgAccentToDocument(accent);
    });
    return () => {
      cancelled = true;
    };
  }, [logoUrl]);
}
