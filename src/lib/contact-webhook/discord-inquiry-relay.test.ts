import { describe, expect, it, vi } from "vitest";
import {
  buildDiscordInquiryPayload,
  isAllowedDiscordWebhookUrl,
  maskEmail,
  maskPhone,
  neutralizeDiscordText,
  relayInquiryToDiscord,
} from "./discord-inquiry-relay.js";
import type { ContactSubmission } from "./contact-webhook-receiver.js";

const submission: ContactSubmission = {
  id: "inquiry-1-abc",
  name: "新山 太郎",
  email: "taro@example.com",
  phone: "090-1234-5678",
  address: "世田谷区",
  message: "@everyone LDKのクロス張替え <@123456> [click](https://evil.example)",
  source: "laporta-hp",
  timestamp: "2026-10-06T00:00:00.000Z",
};

const WEBHOOK = "https://discord.com/api/webhooks/1/abc";

describe("discord-inquiry-relay", () => {
  it("メンション・マスクリンクを無害化し allowed_mentions を空にする", () => {
    const p = buildDiscordInquiryPayload(submission);
    expect(p.allowed_mentions).toEqual({ parse: [] });
    expect(p.content).not.toMatch(/@everyone/);
    expect(p.content).not.toContain("<@123456>");
    expect(p.content).toContain("click (https://evil.example)");
  });

  it("連絡先は既定でマスク、IP 等のメタデータは含めない", () => {
    const p = buildDiscordInquiryPayload(submission);
    expect(p.content).toContain("t***@example.com");
    expect(p.content).toContain("***-5678");
    expect(p.content).not.toContain("taro@example.com");
    expect(p.content).not.toContain("090-1234-5678");
    expect(p.content.length).toBeLessThanOrEqual(2000);
  });

  it("includeContact=true なら入力どおり", () => {
    const p = buildDiscordInquiryPayload(submission, { includeContact: true });
    expect(p.content).toContain("taro@example.com");
  });

  it("長文は切り詰める", () => {
    expect(neutralizeDiscordText("あ".repeat(50), 10)).toContain("以下省略");
    const p = buildDiscordInquiryPayload({ ...submission, message: "x".repeat(5000) });
    expect(p.content.length).toBeLessThanOrEqual(2000);
  });

  it("mask helpers", () => {
    expect(maskEmail("bad")).toBe("***");
    expect(maskPhone("12")).toBe("***");
  });

  it("Discord 公式ホスト以外の URL は拒否（SSRF 対策）", () => {
    expect(isAllowedDiscordWebhookUrl(WEBHOOK)).toBe(true);
    expect(isAllowedDiscordWebhookUrl("http://discord.com/api/webhooks/1/a")).toBe(false);
    expect(isAllowedDiscordWebhookUrl("https://evil.com/api/webhooks/1/a")).toBe(false);
    expect(isAllowedDiscordWebhookUrl("https://discord.com/other")).toBe(false);
    expect(isAllowedDiscordWebhookUrl(undefined)).toBe(false);
  });

  it("未設定なら送信しない（既定 OFF）", async () => {
    const fetchImpl = vi.fn();
    const prev = process.env.DISCORD_INQUIRY_WEBHOOK_URL;
    delete process.env.DISCORD_INQUIRY_WEBHOOK_URL;
    const r = await relayInquiryToDiscord(submission, { fetchImpl: fetchImpl as never });
    if (prev !== undefined) process.env.DISCORD_INQUIRY_WEBHOOK_URL = prev;
    expect(r).toEqual({ status: "skipped", reason: "not_configured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("設定時は JSON を POST、失敗は failed を返す（例外にしない）", async () => {
    const ok = vi.fn(async () => new Response(null, { status: 204 }));
    expect(
      await relayInquiryToDiscord(submission, { webhookUrl: WEBHOOK, fetchImpl: ok as never }),
    ).toEqual({ status: "sent" });
    const call = ok.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe(WEBHOOK);
    expect(JSON.parse(String(call[1].body)).allowed_mentions).toEqual({ parse: [] });

    const ng = vi.fn(async () => new Response("x", { status: 429 }));
    expect(
      await relayInquiryToDiscord(submission, { webhookUrl: WEBHOOK, fetchImpl: ng as never }),
    ).toEqual({ status: "failed", httpStatus: 429 });

    const boom = vi.fn(async () => {
      throw new Error("network");
    });
    expect(
      await relayInquiryToDiscord(submission, { webhookUrl: WEBHOOK, fetchImpl: boom as never }),
    ).toMatchObject({ status: "failed", error: "network" });
  });
});
