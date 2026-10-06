/**
 * Stripe 無料トライアル周りの純粋関数（Vercel Function から呼ぶ・テスト対象）。
 *
 * 参照（Stripe 公式）:
 *   - https://docs.stripe.com/payments/checkout/free-trials
 *   - https://docs.stripe.com/billing/subscriptions/trials/free-trials
 *   - https://docs.stripe.com/billing/subscriptions/webhooks
 *     customer.subscription.trial_will_end はトライアル終了の 3 日前（Dashboard 設定で変更可）に届く。
 */

export type SubscriptionStatus =
  | "active"
  | "canceled"
  | "past_due"
  | "trialing"
  | "incomplete";

const KNOWN_STATUSES: readonly SubscriptionStatus[] = [
  "active",
  "canceled",
  "past_due",
  "trialing",
  "incomplete",
];

/**
 * Stripe Subscription.status を public.subscriptions.status の CHECK 制約内に正規化する。
 * （incomplete_expired / unpaid / paused は該当なし → 近い状態へ寄せる）
 */
export function normalizeSubscriptionStatus(
  status: string | null | undefined,
  fallback: SubscriptionStatus = "active",
): SubscriptionStatus {
  if (!status) return fallback;
  if ((KNOWN_STATUSES as readonly string[]).includes(status)) {
    return status as SubscriptionStatus;
  }
  if (status === "unpaid") return "past_due";
  if (status === "incomplete_expired" || status === "paused") return "canceled";
  return fallback;
}

/**
 * 1 ユーザー 1 回までのトライアル判定。
 * 既に Stripe サブスクリプション（過去分を含む）が紐付いているユーザーには付与しない。
 */
export function isTrialEligible(
  existing: { stripe_subscription_id?: string | null } | null | undefined,
): boolean {
  return !existing?.stripe_subscription_id;
}

export type TrialWillEndEmailInput = {
  /** トライアル終了 (Unix 秒) */
  trialEnd: number | null | undefined;
  planLabel: string;
  monthlyPriceJpy: number | null;
  /** 支払い方法が登録済みか（未登録なら終了時に自動キャンセルされる旨を伝える） */
  hasPaymentMethod: boolean;
  appBaseUrl: string;
  brandName?: string;
};

function formatJstDate(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(d);
}

/** trial_will_end 受信時に顧客へ送るリマインドメール（日本語）。 */
export function buildTrialWillEndEmail(input: TrialWillEndEmailInput): {
  subject: string;
  text: string;
} {
  const brand = input.brandName ?? "LapoSite";
  const endLabel =
    typeof input.trialEnd === "number" && Number.isFinite(input.trialEnd)
      ? formatJstDate(input.trialEnd)
      : "まもなく";
  const priceLabel =
    typeof input.monthlyPriceJpy === "number"
      ? `月額¥${input.monthlyPriceJpy.toLocaleString("ja-JP")}`
      : "所定の月額料金";
  const base = input.appBaseUrl.replace(/\/$/, "");

  const lines = [
    `${brand}をご利用いただきありがとうございます。`,
    "",
    `${input.planLabel}プランの無料トライアルは ${endLabel} に終了します。`,
  ];
  if (input.hasPaymentMethod) {
    lines.push(
      `終了後は自動的に有料プラン（${priceLabel}）へ移行し、ご登録のお支払い方法に請求されます。`,
      "継続を希望されない場合は、トライアル終了までに解約手続きをお願いします（終了前の解約で料金は発生しません）。",
    );
  } else {
    lines.push(
      "お支払い方法が未登録のため、このままトライアルが終了するとサブスクリプションは自動的にキャンセルされ、フリープランに戻ります（データは保持されます）。",
      `継続をご希望の場合は、料金ページからお申し込みください: ${base}/#/pricing`,
    );
  }
  lines.push(
    "",
    `プラン・料金: ${base}/#/pricing`,
    "ご不明点・解約のご依頼: info@laporta.co.jp",
    "",
    "株式会社ラポルタ",
  );

  return {
    subject: `[${brand}] 無料トライアルは${endLabel}に終了します`,
    text: lines.join("\n"),
  };
}
