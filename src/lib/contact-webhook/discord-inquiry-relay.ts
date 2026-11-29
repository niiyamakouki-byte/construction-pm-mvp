/**
 * discord-inquiry-relay — サイト問い合わせの要約を Discord Webhook へ中継する（ラポ秘書向け）。
 *
 * - env `DISCORD_INQUIRY_WEBHOOK_URL` が未設定なら何もしない（既定 OFF）。
 *   実際の Webhook 作成（#galleria-rixen統治 等）と有効化はオーナー / ラポ秘書の合意後に行う。
 * - 送るのは利用者がフォームに入力した内容のみ。IP・UA 等のメタデータは送らない。
 *   連絡先（メール・電話）は既定でマスク。`DISCORD_INQUIRY_INCLUDE_CONTACT=1` で全文。
 * - @everyone / @here / ロール・ユーザーメンションは無効化（allowed_mentions.parse=[] + 文字列無害化）。
 */

import type { ContactSubmission } from "./contact-webhook-receiver.js";

const MAX_MESSAGE_CHARS = 1200;
const MAX_FIELD_CHARS = 120;

export type DiscordWebhookPayload = {
  username: string;
  content: string;
  allowed_mentions: { parse: never[] };
};

/** Discord で解釈される記法（メンション・マスクリンク・コードブロック崩し）を無害化する */
export function neutralizeDiscordText(input: string, maxChars: number): string {
  let s = input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/@(everyone|here)/gi, "@\u200b$1")
    .replace(/<(@[!&]?|#)(\d+)>/g, "<$1\u200b$2>")
    .replace(/\[([^\]]*)\]\((https?:[^)]*)\)/gi, "$1 ($2)")
    .replace(/`{3,}/g, "ʼʼʼ");
  if (s.length > maxChars) s = `${s.slice(0, maxChars)}…（以下省略）`;
  return s;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "***";
  return `***-${digits.slice(-4)}`;
}

export function buildDiscordInquiryPayload(
  submission: ContactSubmission,
  opts: { includeContact?: boolean; estimateSummary?: string } = {},
): DiscordWebhookPayload {
  const f = (v: string) => neutralizeDiscordText(v, MAX_FIELD_CHARS);
  const email = opts.includeContact ? submission.email : maskEmail(submission.email);
  const phone = submission.phone
    ? opts.includeContact
      ? submission.phone
      : maskPhone(submission.phone)
    : "未入力";

  const lines = [
    "📨 **サイト問い合わせ**（ラポ秘書: 一次対応の下書きをお願いします）",
    `受付ID: ${f(submission.id)}`,
    `送信元: ${f(submission.source)} / 受信: ${f(submission.timestamp)}`,
    `お名前: ${f(submission.name)}`,
    `メール: ${f(email)} / 電話: ${f(phone)}`,
    ...(submission.address ? [`エリア/住所: ${f(submission.address)}`] : []),
    "",
    "```",
    neutralizeDiscordText(submission.message, MAX_MESSAGE_CHARS),
    "```",
    ...(opts.estimateSummary
      ? ["AI概算（参考）:", neutralizeDiscordText(opts.estimateSummary, 300)]
      : []),
  ];
  let content = lines.join("\n");
  if (content.length > 1990) content = `${content.slice(0, 1985)}…`;

  return { username: "LapoSite 問い合わせ", content, allowed_mentions: { parse: [] } };
}

/** Webhook URL が Discord 公式ホストの /api/webhooks/ であることを検証（SSRF 対策） */
export function isAllowedDiscordWebhookUrl(raw: string | undefined | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"].includes(
        u.hostname,
      ) &&
      u.pathname.startsWith("/api/webhooks/")
    );
  } catch {
    return false;
  }
}

export type RelayResult =
  | { status: "skipped"; reason: "not_configured" | "invalid_url" }
  | { status: "sent" }
  | { status: "failed"; httpStatus?: number; error?: string };

export async function relayInquiryToDiscord(
  submission: ContactSubmission,
  deps: {
    webhookUrl?: string;
    includeContact?: boolean;
    estimateSummary?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<RelayResult> {
  const url = deps.webhookUrl ?? process.env.DISCORD_INQUIRY_WEBHOOK_URL;
  if (!url) return { status: "skipped", reason: "not_configured" };
  if (!isAllowedDiscordWebhookUrl(url)) return { status: "skipped", reason: "invalid_url" };

  const includeContact =
    deps.includeContact ?? process.env.DISCORD_INQUIRY_INCLUDE_CONTACT === "1";
  const payload = buildDiscordInquiryPayload(submission, {
    includeContact,
    estimateSummary: deps.estimateSummary,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 5000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) return { status: "failed", httpStatus: res.status };
    return { status: "sent" };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
