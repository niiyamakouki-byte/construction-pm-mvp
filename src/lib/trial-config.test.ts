import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRIAL_DAYS,
  MAX_TRIAL_DAYS,
  resolveTrialDays,
  resolveTrialPaymentMethodCollection,
} from "./trial-config.js";

describe("resolveTrialDays", () => {
  it("未設定・空・不正値は既定14日", () => {
    expect(DEFAULT_TRIAL_DAYS).toBe(14);
    expect(resolveTrialDays(undefined)).toBe(14);
    expect(resolveTrialDays(null)).toBe(14);
    expect(resolveTrialDays("")).toBe(14);
    expect(resolveTrialDays("abc")).toBe(14);
    expect(resolveTrialDays("-3")).toBe(14);
    expect(resolveTrialDays("7.5")).toBe(14);
  });

  it("整数はそのまま、0はトライアル無効", () => {
    expect(resolveTrialDays("30")).toBe(30);
    expect(resolveTrialDays(" 7 ")).toBe(7);
    expect(resolveTrialDays("0")).toBe(0);
  });

  it("Stripe の上限730日で丸める", () => {
    expect(resolveTrialDays("9999")).toBe(MAX_TRIAL_DAYS);
  });
});

describe("resolveTrialPaymentMethodCollection", () => {
  it("既定は always、if_required のみ切替", () => {
    expect(resolveTrialPaymentMethodCollection(undefined)).toBe("always");
    expect(resolveTrialPaymentMethodCollection("always")).toBe("always");
    expect(resolveTrialPaymentMethodCollection("bogus")).toBe("always");
    expect(resolveTrialPaymentMethodCollection("if_required")).toBe("if_required");
  });
});
