/**
 * spam-guard — 外部フォーム受信（/api/push/contact）向けの軽量スパム対策。
 *
 * - ハニーポット: 人間には見えない項目（website / company_url）に値があれば bot と判定
 * - レート制限: IP 単位・メールアドレス単位のスライディングウィンドウ（インメモリ）
 * - 重複抑止: 同一メール+同一本文の短時間連投
 * - 本文ヒューリスティクス: URL の過剰な貼り付け
 *
 * 注意: Vercel Functions のインメモリ状態はインスタンス単位・コールドスタートで消える
 * ベストエフォート。恒久的な制限が必要になったら Upstash Redis / Vercel KV へ差し替える
 * （RateLimitStore インターフェースを実装すればよい）。
 */

export type SpamVerdict =
  | { ok: true }
  | { ok: false; reason: "honeypot" | "too_many_links" }
  | { ok: false; reason: "rate_limited" | "duplicate"; retryAfterSec: number };

export interface RateLimitStore {
  /** key のヒット時刻（ms）配列を返す */
  get(key: string): number[];
  set(key: string, hits: number[]): void;
}

export function createMemoryStore(maxKeys = 5000): RateLimitStore {
  const map = new Map<string, number[]>();
  return {
    get: (key) => map.get(key) ?? [],
    set: (key, hits) => {
      if (!map.has(key) && map.size >= maxKeys) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(key, hits);
    },
  };
}

export type SpamGuardOptions = {
  windowMs?: number;
  perIpLimit?: number;
  perEmailLimit?: number;
  maxLinks?: number;
  store?: RateLimitStore;
  now?: () => number;
};

const HONEYPOT_FIELDS = ["website", "company_url", "url_hp"] as const;

/** 非可逆な短いハッシュ（キーに生のメールアドレスを保持しないため） */
function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export function extractClientIp(
  headers: Record<string, string | string[] | undefined>,
): string {
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const xff = pick(headers["x-forwarded-for"]);
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return pick(headers["x-real-ip"])?.trim() || "unknown";
}

export function createSpamGuard(options: SpamGuardOptions = {}) {
  const windowMs = options.windowMs ?? 10 * 60 * 1000;
  const perIpLimit = options.perIpLimit ?? 20;
  const perEmailLimit = options.perEmailLimit ?? 3;
  const maxLinks = options.maxLinks ?? 3;
  const store = options.store ?? createMemoryStore();
  const now = options.now ?? (() => Date.now());

  function hit(key: string, limit: number, t: number): number | null {
    const recent = store.get(key).filter((ts) => t - ts < windowMs);
    if (recent.length >= limit) {
      store.set(key, recent);
      const retryAfterMs = windowMs - (t - recent[0]);
      return Math.max(1, Math.ceil(retryAfterMs / 1000));
    }
    recent.push(t);
    store.set(key, recent);
    return null;
  }

  return function check(
    rawPayload: Record<string, unknown>,
    clientIp: string,
  ): SpamVerdict {
    for (const field of HONEYPOT_FIELDS) {
      const v = rawPayload[field];
      if (typeof v === "string" && v.trim() !== "") return { ok: false, reason: "honeypot" };
    }

    const message = typeof rawPayload.message === "string" ? rawPayload.message : "";
    const links = message.match(/https?:\/\//gi)?.length ?? 0;
    if (links > maxLinks) return { ok: false, reason: "too_many_links" };

    const t = now();
    const email =
      typeof rawPayload.email === "string" ? rawPayload.email.trim().toLowerCase() : "";

    const dupKey = `dup:${shortHash(`${email}\n${message.trim()}`)}`;
    const dupRetry = hit(dupKey, 1, t);
    if (dupRetry !== null) return { ok: false, reason: "duplicate", retryAfterSec: dupRetry };

    const ipRetry = hit(`ip:${clientIp}`, perIpLimit, t);
    if (ipRetry !== null) return { ok: false, reason: "rate_limited", retryAfterSec: ipRetry };

    if (email) {
      const emailRetry = hit(`em:${shortHash(email)}`, perEmailLimit, t);
      if (emailRetry !== null) {
        return { ok: false, reason: "rate_limited", retryAfterSec: emailRetry };
      }
    }
    return { ok: true };
  };
}
