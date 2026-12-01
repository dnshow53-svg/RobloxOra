// Shared persistent JSON store helper for serverless deployments (Upstash Redis / Vercel KV REST API with /tmp fallback)

const STORE_KEY = 'robuxora:store:v2';

function getRedisCredentials() {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

export function isPersistentKvConfigured() {
  return Boolean(getRedisCredentials());
}

export function getPersistenceMode() {
  if (isPersistentKvConfigured()) return 'redis';
  if (process.env.VERCEL) return 'ephemeral-tmp';
  return 'local-disk';
}

export async function readStoreFromKv() {
  const creds = getRedisCredentials();
  if (!creds) return null;
  try {
    const res = await fetch(`${creds.url}/get/${encodeURIComponent(STORE_KEY)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${creds.token}`,
      },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data.result !== 'string' || !data.result.trim()) {
      return null;
    }
    return JSON.parse(data.result);
  } catch {
    return null;
  }
}

export async function writeStoreToKv(store) {
  const creds = getRedisCredentials();
  if (!creds) return false;
  try {
    const serialized = JSON.stringify(store);
    const res = await fetch(creds.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', STORE_KEY, serialized]),
    });
    return res.ok;
  } catch {
    return false;
  }
}
