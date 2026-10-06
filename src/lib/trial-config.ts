/**
 * 有料プラン（Stripe サブスクリプション）の無料トライアル設定。
 *
 * - 期間はサーバー側 env `TRIAL_DAYS`（Checkout に渡す値）、クライアント表示は
 *   `VITE_TRIAL_DAYS` で上書きできる。どちらも未設定なら 14 日。
 * - Stripe の制約: Checkout の `subscription_data.trial_period_days` は 1 以上、
 *   トライアルは最大 730 日（2 年）。0 はトライアル無効として扱う。
 *   https://docs.stripe.com/api/checkout/sessions/create
 *   https://docs.stripe.com/payments/checkout/free-trials
 * - 支払い方法の事前登録: 既定は `always`（Checkout でカード登録 → 無料期間後に自動課金）。
 *   `if_required` にするとカード無しで開始でき、無料期間終了時にカード未登録なら
 *   `missing_payment_method=cancel` によりサブスクリプションを自動キャンセルする。
 */

export const DEFAULT_TRIAL_DAYS = 14;
export const MAX_TRIAL_DAYS = 730;

export type TrialPaymentMethodCollection = "always" | "if_required";

/**
 * env 文字列からトライアル日数を解決する。
 * 未設定/空/不正値 → 14。"0" → 0（トライアル無効）。上限 730 で丸める。
 */
export function resolveTrialDays(raw: string | undefined | null): number {
  if (raw === undefined || raw === null) return DEFAULT_TRIAL_DAYS;
  const trimmed = String(raw).trim();
  if (trimmed === "") return DEFAULT_TRIAL_DAYS;
  if (!/^\d+$/.test(trimmed)) return DEFAULT_TRIAL_DAYS;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_TRIAL_DAYS;
  return Math.min(n, MAX_TRIAL_DAYS);
}

/** env 文字列から Checkout の payment_method_collection を解決する（既定 always）。 */
export function resolveTrialPaymentMethodCollection(
  raw: string | undefined | null,
): TrialPaymentMethodCollection {
  return typeof raw === "string" && raw.trim() === "if_required" ? "if_required" : "always";
}
