import { describe, expect, it } from "vitest";
import {
  buildTrialWillEndEmail,
  isTrialEligible,
  normalizeSubscriptionStatus,
} from "./stripe-trial.js";

describe("normalizeSubscriptionStatus", () => {
  it("既知の状態はそのまま", () => {
    expect(normalizeSubscriptionStatus("trialing")).toBe("trialing");
    expect(normalizeSubscriptionStatus("active")).toBe("active");
  });
  it("DB CHECK 制約外の状態を寄せる", () => {
    expect(normalizeSubscriptionStatus("unpaid")).toBe("past_due");
    expect(normalizeSubscriptionStatus("paused")).toBe("canceled");
    expect(normalizeSubscriptionStatus("incomplete_expired")).toBe("canceled");
    expect(normalizeSubscriptionStatus(undefined)).toBe("active");
  });
});

describe("isTrialEligible", () => {
  it("Stripe サブスク履歴がなければ対象", () => {
    expect(isTrialEligible(null)).toBe(true);
    expect(isTrialEligible({ stripe_subscription_id: null })).toBe(true);
  });
  it("既に Stripe サブスクがあれば対象外（1人1回）", () => {
    expect(isTrialEligible({ stripe_subscription_id: "sub_123" })).toBe(false);
  });
});

describe("buildTrialWillEndEmail", () => {
  // 2026-10-20 00:00 JST
  const trialEnd = Date.UTC(2026, 9, 19, 15, 0, 0) / 1000;

  it("カード登録済み: 自動移行と金額・解約方法を明記", () => {
    const { subject, text } = buildTrialWillEndEmail({
      trialEnd,
      planLabel: "スタンダード",
      monthlyPriceJpy: 20000,
      hasPaymentMethod: true,
      appBaseUrl: "https://laposite.vercel.app/",
    });
    expect(subject).toContain("2026年10月20日");
    expect(text).toContain("スタンダードプランの無料トライアルは 2026年10月20日 に終了します");
    expect(text).toContain("月額¥20,000");
    expect(text).toContain("終了前の解約で料金は発生しません");
    expect(text).toContain("https://laposite.vercel.app/#/pricing");
  });

  it("カード未登録: 自動キャンセルされる旨を案内", () => {
    const { text } = buildTrialWillEndEmail({
      trialEnd: null,
      planLabel: "プロ",
      monthlyPriceJpy: null,
      hasPaymentMethod: false,
      appBaseUrl: "https://example.com",
    });
    expect(text).toContain("まもなく");
    expect(text).toContain("自動的にキャンセル");
    expect(text).not.toContain("請求されます");
  });
});
