// All GDELT DOC queries on a warm worker share one limit. No article data,
// search terms or member information is kept between scans.
const spacing = 6000;
const minimumAttempt = 2500;

export class FeedHttpError extends Error {
  status: number;
  retryAfter: string | null;
  constructor(status: number, retryAfter: string | null) {
    super('HTTP '+status);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function retryTime(value: string | null, now: number) {
  const text = value?.trim() || '';
  if (/^\d+$/.test(text)) return now + Number(text)*1000;
  const date = Date.parse(text);
  return Number.isFinite(date) ? date : 0;
}

export function createGdeltGate(
  now: () => number = Date.now,
  sleep: (ms:number) => Promise<void> = ms => new Promise(resolve=>setTimeout(resolve,ms))
) {
  let next = 0, busy = false;
  return async function request<T>(read: () => Promise<T>, deadline: number): Promise<T> {
    // Concurrent scans may use the archive instead of queueing behind a long request.
    if (busy) throw Error('GDELT busy');
    busy = true;
    try {
      for (let attempt=0;;attempt++) {
        const delay = next - now();
        if (next + minimumAttempt > deadline) throw Error('GDELT cooldown');
        if (delay > 0) await sleep(delay);
        if (now() < next) throw Error('GDELT cooldown');
        if (now()+minimumAttempt > deadline) throw Error('Time budget exceeded');
        next = now()+spacing;
        try {
          return await read();
        } catch (error) {
          const http = error instanceof FeedHttpError ? error : null;
          if (http) {
            const retryAt = retryTime(http.retryAfter,now());
            next = Math.max(next, retryAt);
            if (http.status===429 && retryAt<=now()) next=Math.max(next,now()+10000);
          }
          const transient = http ? [408,429,500,502,503,504].includes(http.status)
            : error instanceof TypeError || (error instanceof Error && ['AbortError','TimeoutError'].includes(error.name));
          // A long Retry-After goes straight to the archive. Keep the original
          // error on this search and prevent later searches from jumping the queue.
          if (!transient || attempt || next + minimumAttempt > deadline) throw error;
        }
      }
    } finally { busy = false; }
  };
}
