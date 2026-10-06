/**
 * Vercel Serverless Function: POST /api/push/contact
 *
 * 経緯: 本来 /api/notify のような独立エンドポイントにすべき内容だが、本プロジェクトは
 * 既に Hobby プランの Serverless Functions 上限(12)に到達済み（api/cron/supabase-keepalive.ts,
 * api/freee/[resource].ts のコメント参照）。api/push/[action].ts は既存の [action] 動的セグメント
 * ディスパッチャで新規ファイルを増やさず機能追加できるため、ここに間借りする
 * （Web Push とは無関係。ルーティングのみ共用）。
 *
 * 問い合わせフォーム（laporta-hp /contact または GenbaHub 自身の問い合わせ導線）から送られた
 * payload を受信し、正常な場合のみ運営(niiyama@laporta.co.jp)へ通知メールを送る。
 * 認証不要（外部フォームからの受信を想定）。
 *
 * リクエスト body (JSON): { payload: ContactPayload }
 *
 * スパム対策（spam-guard）: ハニーポット(website/company_url)・IP/メール単位レート制限・
 * 同一内容の連投抑止。ハニーポット検知時は bot に悟らせないため 200 を返して何もしない。
 *
 * ラポ秘書への中継（任意）: env DISCORD_INQUIRY_WEBHOOK_URL が設定されている場合のみ、
 * 受付済み問い合わせの要約（連絡先は既定マスク）を Discord Webhook へ投稿する。
 * 未設定（既定）なら何もしない。中継失敗は問い合わせ受付の成否に影響させない。
 */
import {
  receiveContactSubmission,
  receiveContactSubmissionAndNotify,
  type ContactPayload,
  type ContactSubmission,
} from "../../lib/contact-webhook/contact-webhook-receiver.js";
import { createSpamGuard, extractClientIp } from "../../lib/contact-webhook/spam-guard.js";
import { relayInquiryToDiscord } from "../../lib/contact-webhook/discord-inquiry-relay.js";

const spamGuard = createSpamGuard();

async function relaySafely(submission: ContactSubmission | null): Promise<void> {
  if (!submission) return;
  try {
    const r = await relayInquiryToDiscord(submission);
    if (r.status === "failed") console.error("[push/contact] discord relay failed:", r);
    if (r.status === "skipped" && r.reason === "invalid_url") {
      console.warn("[push/contact] DISCORD_INQUIRY_WEBHOOK_URL is not a discord.com webhook URL");
    }
  } catch (err) {
    console.error("[push/contact] discord relay threw:", err);
  }
}

type VercelRequest = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type VercelResponse = {
  status: (code: number) => VercelResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
};

function parseBody(body: unknown): Record<string, unknown> {
  if (typeof body === "string") {
    try {
      return JSON.parse(body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (body && typeof body === "object") return body as Record<string, unknown>;
  return {};
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ ok: false, error: "POST のみ受け付けます" });
    return;
  }

  const body = parseBody(req.body);
  const rawPayload =
    body.payload && typeof body.payload === "object"
      ? (body.payload as Record<string, unknown>)
      : {};
  const payload = rawPayload as ContactPayload;

  const verdict = spamGuard(rawPayload, extractClientIp(req.headers));
  if (!verdict.ok) {
    if (verdict.reason === "honeypot") {
      res.status(200).json({ ok: true });
      return;
    }
    if (verdict.reason === "too_many_links") {
      res.status(400).json({
        ok: false,
        errors: [{ field: "message", message: "URL の記載が多すぎます" }],
      });
      return;
    }
    res.setHeader("Retry-After", String("retryAfterSec" in verdict ? verdict.retryAfterSec : 60));
    res.status(429).json({
      ok: false,
      error: "短時間に送信が集中しています。しばらくしてから再度お試しください。",
    });
    return;
  }

  // バリデーション済み submission（Discord 中継用。メール送信の成否に関係なく使う）
  const validated = receiveContactSubmission(payload);
  const validatedSubmission = validated.ok ? validated.submission : null;

  try {
    const result = await receiveContactSubmissionAndNotify(payload);

    if (!result.ok) {
      res.status(400).json({ ok: false, errors: result.errors });
      return;
    }

    await relaySafely(
      "notification" in result ? result.notification.submission : validatedSubmission,
    );

    if (!("notification" in result)) {
      // receiveContactSubmissionAndNotify は ok:true の場合、必ず notification を含む。
      // 型上の網羅性のためだけの分岐（実行時には到達しない）。
      res.status(200).json({ ok: true, submissionId: result.submission.id });
      return;
    }

    res.status(200).json({
      ok: true,
      submissionId: result.notification.submission.id,
      emailId: result.notification.email.id,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "不明なエラー";
    console.error("[push/contact] failed:", err);
    // メール送信に失敗しても、ラポ秘書側で拾えるよう中継は試みる
    await relaySafely(validatedSubmission);
    res.status(502).json({ ok: false, error: `メール送信に失敗しました: ${message}` });
  }
}
