import { describe, expect, it } from "vitest";
import { createSpamGuard, extractClientIp } from "./spam-guard.js";

const base = { name: "山田", email: "a@example.com", message: "内装の相談です" };

describe("spam-guard", () => {
  it("通常の送信は通す", () => {
    const guard = createSpamGuard();
    expect(guard(base, "1.1.1.1")).toEqual({ ok: true });
  });

  it("ハニーポットに値があれば honeypot", () => {
    const guard = createSpamGuard();
    expect(guard({ ...base, website: "http://spam" }, "1.1.1.1")).toEqual({
      ok: false,
      reason: "honeypot",
    });
  });

  it("URL が多すぎる本文は弾く", () => {
    const guard = createSpamGuard({ maxLinks: 2 });
    const message = "https://a https://b https://c";
    expect(guard({ ...base, message }, "1.1.1.1")).toMatchObject({ reason: "too_many_links" });
  });

  it("同一メール+同一本文の連投は duplicate", () => {
    const guard = createSpamGuard();
    guard(base, "1.1.1.1");
    expect(guard(base, "2.2.2.2")).toMatchObject({ ok: false, reason: "duplicate" });
  });

  it("メール単位のレート制限（既定3件/10分）とウィンドウ経過後の解除", () => {
    let t = 0;
    const guard = createSpamGuard({ now: () => t });
    for (let i = 0; i < 3; i++) {
      expect(guard({ ...base, message: `m${i}` }, `9.9.9.${i}`).ok).toBe(true);
    }
    const v = guard({ ...base, message: "m3" }, "9.9.9.9");
    expect(v).toMatchObject({ ok: false, reason: "rate_limited" });
    if (!v.ok && "retryAfterSec" in v) expect(v.retryAfterSec).toBeGreaterThan(0);
    t += 10 * 60 * 1000 + 1;
    expect(guard({ ...base, message: "m4" }, "9.9.9.9").ok).toBe(true);
  });

  it("IP 単位のレート制限", () => {
    const guard = createSpamGuard({ perIpLimit: 2 });
    expect(guard({ ...base, email: "x1@e.com" }, "5.5.5.5").ok).toBe(true);
    expect(guard({ ...base, email: "x2@e.com" }, "5.5.5.5").ok).toBe(true);
    expect(guard({ ...base, email: "x3@e.com" }, "5.5.5.5")).toMatchObject({
      reason: "rate_limited",
    });
  });

  it("extractClientIp は x-forwarded-for の先頭を使う", () => {
    expect(extractClientIp({ "x-forwarded-for": "3.3.3.3, 10.0.0.1" })).toBe("3.3.3.3");
    expect(extractClientIp({ "x-real-ip": "4.4.4.4" })).toBe("4.4.4.4");
    expect(extractClientIp({})).toBe("unknown");
  });
});
