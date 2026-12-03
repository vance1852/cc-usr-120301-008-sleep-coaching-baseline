// 基础工具：标识、确定性随机、统计、稳定 JSON。
import crypto from "node:crypto";

export function stableId(prefix, ...parts) {
  const raw = parts.map((p) => String(p ?? "")).join("|");
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 10);
  return `${prefix}_${hash}`;
}

export function shortHash(value) {
  return crypto.createHash("sha256").update(canonicalJson(value)).digest("hex").slice(0, 12);
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

// 确定性 PRNG（mulberry32），保证合成场景可复现。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

export function round0(n) {
  return Math.round(n);
}

export function median(numbers) {
  const xs = numbers.filter((n) => Number.isFinite(n)).map(Number).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function mean(numbers) {
  const xs = numbers.filter((n) => Number.isFinite(n)).map(Number);
  if (xs.length === 0) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function quantile(numbers, q) {
  const xs = numbers.filter((n) => Number.isFinite(n)).map(Number).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const pos = (xs.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return xs[base + 1] !== undefined ? xs[base] + (xs[base + 1] - xs[base]) * rest : xs[base];
}

export function pct(numerator, denominator) {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 100);
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function uniqueBy(items, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
