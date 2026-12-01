import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const CACHE_DIR = process.env.DEPSENTRY_CACHE || path.join(os.homedir(), '.cache', 'depsentry');
const DAY = 24 * 3600e3;
export const settings = { cache: true };

let dirReady;
const fileFor = (key) => path.join(CACHE_DIR, createHash('sha1').update(key).digest('hex') + '.json');

export async function cacheGet(key, ttl = DAY) {
  if (!settings.cache) return undefined;
  try {
    const { t, v } = JSON.parse(await readFile(fileFor(key), 'utf8'));
    return Date.now() - t < ttl ? v : undefined;
  } catch {
    return undefined;
  }
}

export async function cacheSet(key, v) {
  dirReady ??= mkdir(CACHE_DIR, { recursive: true });
  await dirReady;
  await writeFile(fileFor(key), JSON.stringify({ t: Date.now(), v }));
}

export async function cached(key, fn, ttl = DAY) {
  const hit = await cacheGet(key, ttl);
  if (hit !== undefined) return hit;
  const v = await fn();
  await cacheSet(key, v);
  return v;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns parsed JSON, or null on 404.
export async function getJson(url, { method = 'GET', body, retries = 4 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: { 'user-agent': 'depsentry/0.1', accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(45000),
      });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) {
        const wait = Math.min(Number(res.headers.get('retry-after')) * 1000 || 1500 * 2 ** attempt, 20000);
        lastErr = new Error(`${res.status} from ${new URL(url).host}`);
        await sleep(wait);
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`${res.status} from ${new URL(url).host}`), { fatal: true });
      return await res.json();
    } catch (err) {
      if (err.fatal) throw err;
      lastErr = err;
      await sleep(800 * 2 ** attempt);
    }
  }
  throw lastErr;
}

export async function pool(items, limit, fn) {
  const list = [...items];
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const idx = i++;
      await fn(list[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
}

export const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
