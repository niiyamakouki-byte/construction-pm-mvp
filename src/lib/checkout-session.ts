/**
 * Stripe Checkout Session 作成のサーバーサイドロジック。
 *
 * Vercel Serverless Function（/api/checkout-session.ts）から呼び出される
 * テスタブルなコア。Stripe SDK は依存性注入可能にしておき、
 * ユニットテストではモックを渡せるようにする。
 *
 * 現時点では TEST MODE 専用。STRIPE_TEST_SECRET_KEY が未設定の場合は
 * 呼び出し元で設定エラーを返す想定。
 *
 * セキュリティ方針:
 *   priceId はクライアントから受け取らず、ここに来るまでにサーバー側で
 *   plan → priceId のマッピングが解決済みである必要がある。
 */

export type CheckoutPlanId = "standard" | "pro";

export type CreateCheckoutSessionInput = {
  plan: CheckoutPlanId;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string;
  clientReferenceId?: string;
  /**
   * 無料トライアル日数。1 以上なら subscription_data.trial_period_days として渡す。
   * 0 / 未指定ならトライアル無し（Checkout 完了 = 即課金）。
   */
  trialPeriodDays?: number;
  /** トライアル時の支払い方法収集。既定 always（カード登録必須）。 */
  paymentMethodCollection?: "always" | "if_required";
};

export type CreateCheckoutSessionResult = {
  sessionId: string;
  url: string;
};

/**
 * Stripe SDK の `checkout.sessions.create` と同じ形のメソッドを持つ最小インターフェース。
 * ユニットテストでモックを差し込むためにこの形で受け取る。
 */
export type StripeCheckoutSessionsAPI = {
  create: (params: Record<string, unknown>) => Promise<{
    id: string;
    url: string | null;
  }>;
};

/**
 * Checkout Session を作成する。
 * URL が Stripe から返らない場合はエラー。
 */
export async function createCheckoutSession(
  stripeCheckout: StripeCheckoutSessionsAPI,
  input: CreateCheckoutSessionInput,
): Promise<CreateCheckoutSessionResult> {
  if (!input.priceId) {
    throw new Error("priceId が指定されていません");
  }
  if (input.plan !== "standard" && input.plan !== "pro") {
    throw new Error(`未対応のプランです: ${String(input.plan)}`);
  }

  const trialDays =
    typeof input.trialPeriodDays === "number" && Number.isInteger(input.trialPeriodDays)
      ? input.trialPeriodDays
      : 0;
  if (trialDays < 0 || trialDays > 730) {
    throw new Error(`trialPeriodDays は 0〜730 の整数で指定してください: ${trialDays}`);
  }

  // Stripe: subscription_data.trial_period_days は 1 以上。
  // missing_payment_method=cancel は「カード未登録のままトライアル終了」時の安全弁
  // （payment_method_collection=always のときは常にカードがあるため実質発火しない）。
  const trialParams =
    trialDays > 0
      ? {
          subscription_data: {
            trial_period_days: trialDays,
            trial_settings: {
              end_behavior: { missing_payment_method: "cancel" },
            },
            metadata: { plan: input.plan },
          },
          ...(input.paymentMethodCollection === "if_required"
            ? { payment_method_collection: "if_required" }
            : {}),
        }
      : {};

  const session = await stripeCheckout.create({
    mode: "subscription",
    line_items: [{ price: input.priceId, quantity: 1 }],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
    ...(input.clientReferenceId ? { client_reference_id: input.clientReferenceId } : {}),
    metadata: {
      plan: input.plan,
    },
    ...trialParams,
  });

  if (!session.url) {
    throw new Error("Stripe からセッション URL が返されませんでした");
  }

  return {
    sessionId: session.id,
    url: session.url,
  };
}
