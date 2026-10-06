import { describe, expect, it } from "vitest";
import { resolveEffectivePlan } from "./SubscriptionContext.js";

const row = (plan: string, status: string) => ({
  plan,
  status,
  current_period_end: null,
  stripe_customer_id: "cus_1",
  stripe_subscription_id: "sub_1",
});

describe("resolveEffectivePlan", () => {
  it("Stripe トライアル中(trialing)は有料プランの機能を開放", () => {
    expect(resolveEffectivePlan("trial", row("standard", "trialing"))).toBe("standard");
  });
  it("active / past_due(猶予) も開放", () => {
    expect(resolveEffectivePlan("trial", row("pro", "active"))).toBe("pro");
    expect(resolveEffectivePlan("trial", row("pro", "past_due"))).toBe("pro");
  });
  it("canceled / incomplete は organizations.plan にフォールバック", () => {
    expect(resolveEffectivePlan("trial", row("pro", "canceled"))).toBe("free");
    expect(resolveEffectivePlan("basic", row("pro", "incomplete"))).toBe("standard");
  });
  it("Stripe 行なしは従来どおり", () => {
    expect(resolveEffectivePlan("pro", null)).toBe("pro");
    expect(resolveEffectivePlan(undefined, null)).toBe("free");
  });
});
