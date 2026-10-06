/**
 * Vercel Serverless Function: POST /api/stripe-webhook
 *
 * Stripe イベントを受けて public.subscriptions と public.checkout_sessions を更新する。
 *
 * 必要な環境変数:
 *   - STRIPE_TEST_SECRET_KEY
 *   - STRIPE_WEBHOOK_SECRET       (Stripe ダッシュボードから発行)
 *   - SUPABASE_URL
 *   - SUPABASE_SERVICE_ROLE_KEY
 *   - RESEND_API_KEY              (任意: trial_will_end のリマインドメール送信)
 *   - APP_BASE_URL                (任意: メール内リンクのベース URL)
 *
 * Vercel では Raw body を取得するために bodyParser を無効化する必要がある。
 */
import Stripe from "stripe";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  buildTrialWillEndEmail,
  normalizeSubscriptionStatus,
} from "../src/lib/stripe-trial.js";
import { sendEmail, ResendConfigError } from "../src/lib/email/resend-client.js";

// Provenance: LAPOSITE-STRIPE-IDEMPOTENCY-20260728 / Codex
export const config = {
  api: {
    bodyParser: false,
  },
};

type VercelRequest = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  on: (event: string, cb: (chunk: Buffer) => void) => void;
};

type VercelResponse = {
  status: (code: number) => VercelResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
};

async function readRawBody(req: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve, reject) => {
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))));
  });
}

function toIsoOrNull(epochSeconds: number | null | undefined): string | null {
  if (typeof epochSeconds !== "number" || !Number.isFinite(epochSeconds)) {
    return null;
  }
  return new Date(epochSeconds * 1000).toISOString();
}

function planFromPriceId(priceId: string | null | undefined): "standard" | "pro" | null {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_PRICE_STANDARD) return "standard";
  if (priceId === process.env.STRIPE_PRICE_PRO) return "pro";
  return null;
}

// Stripe API バージョン変更 (basil系) で current_period_end は Subscription 直下から
// 各 SubscriptionItem 側へ移動した。先頭アイテムの値を代表値として扱う。
function subscriptionCurrentPeriodEnd(sub: Stripe.Subscription): number | null {
  return sub.items.data[0]?.current_period_end ?? null;
}

type StripeEventProcessingResult = "processed" | "duplicate" | "in_progress";

/**
 * billing_events の UNIQUE 制約を使って、同じ Stripe event.id の処理権を
 * 1リクエストだけが獲得する。完了前の競合は再送対象として扱う。
 */
export async function processStripeEventOnce(
  supabase: SupabaseClient,
  event: Stripe.Event,
  processEvent: () => Promise<void>,
): Promise<StripeEventProcessingResult> {
  const { error: claimError } = await supabase.from("billing_events").insert({
    stripe_event_id: event.id,
    event_type: event.type,
  });

  if (claimError?.code === "23505") {
    const { data, error: lookupError } = await supabase
      .from("billing_events")
      .select("processed_at")
      .eq("stripe_event_id", event.id)
      .maybeSingle();
    if (lookupError) {
      throw new Error(lookupError.message);
    }
    return data?.processed_at ? "duplicate" : "in_progress";
  }
  if (claimError) {
    throw new Error(claimError.message);
  }

  try {
    await processEvent();
  } catch (err) {
    const { error: releaseError } = await supabase
      .from("billing_events")
      .delete()
      .eq("stripe_event_id", event.id)
      .is("processed_at", null);
    if (releaseError) {
      console.error("[stripe-webhook] failed to release event claim:", releaseError);
    }
    throw err;
  }

  const { error: completeError } = await supabase
    .from("billing_events")
    .update({ processed_at: new Date().toISOString() })
    .eq("stripe_event_id", event.id);
  if (completeError) {
    // 副作用は成功済みなので claim を保持し、再実行による重複を防ぐ。
    throw new Error(completeError.message);
  }
  return "processed";
}

async function handleCheckoutCompleted(
  supabase: SupabaseClient,
  stripe: Stripe,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const userId = session.client_reference_id;
  if (!userId) {
    console.warn(`[stripe-webhook] checkout.session.completed missing client_reference_id: ${session.id}`);
    return;
  }

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id ?? null;
  const customerId =
    typeof session.customer === "string"
      ? session.customer
      : session.customer?.id ?? null;

  const metadataPlan = session.metadata?.plan;
  let plan: "standard" | "pro" | null =
    metadataPlan === "standard" || metadataPlan === "pro" ? metadataPlan : null;

  let currentPeriodEnd: string | null = null;
  // トライアル付き Checkout の場合 Subscription は "trialing" で始まる。
  // 取得できなかった場合のみ従来どおり "active" 扱い。
  let status: ReturnType<typeof normalizeSubscriptionStatus> = "active";
  if (subscriptionId) {
    try {
      const sub = await stripe.subscriptions.retrieve(subscriptionId);
      status = normalizeSubscriptionStatus(sub.status);
      currentPeriodEnd = toIsoOrNull(sub.trial_end ?? subscriptionCurrentPeriodEnd(sub));
      if (!plan) {
        plan = planFromPriceId(sub.items.data[0]?.price.id);
      }
    } catch (err) {
      console.error("[stripe-webhook] failed to retrieve subscription:", err);
    }
  }

  if (!plan) {
    console.warn(`[stripe-webhook] could not determine plan for session ${session.id}`);
    return;
  }

  const { error } = await supabase
    .from("subscriptions")
    .upsert(
      {
        user_id: userId,
        plan,
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
        status,
        current_period_end: currentPeriodEnd,
      },
      { onConflict: "user_id" },
    );
  if (error) {
    console.error("[stripe-webhook] subscriptions upsert failed:", error);
    throw new Error(error.message);
  }

  // 監査ログ側の status / amount_total も更新
  const { error: auditErr } = await supabase
    .from("checkout_sessions")
    .update({
      status: "completed",
      amount_total: session.amount_total,
      currency: session.currency,
    })
    .eq("stripe_session_id", session.id);
  if (auditErr) {
    console.error("[stripe-webhook] checkout_sessions update failed:", auditErr);
  }
}

async function handleSubscriptionUpdated(
  supabase: SupabaseClient,
  sub: Stripe.Subscription,
): Promise<void> {
  const plan = planFromPriceId(sub.items.data[0]?.price.id);
  const update: Record<string, unknown> = {
    status: normalizeSubscriptionStatus(sub.status),
    current_period_end: toIsoOrNull(
      sub.status === "trialing" && sub.trial_end
        ? sub.trial_end
        : subscriptionCurrentPeriodEnd(sub),
    ),
  };
  if (plan) update.plan = plan;

  const { error } = await supabase
    .from("subscriptions")
    .update(update)
    .eq("stripe_subscription_id", sub.id);
  if (error) {
    console.error("[stripe-webhook] subscriptions update failed:", error);
    throw new Error(error.message);
  }
}

async function handleSubscriptionDeleted(
  supabase: SupabaseClient,
  sub: Stripe.Subscription,
): Promise<void> {
  const { error } = await supabase
    .from("subscriptions")
    .update({
      status: "canceled",
      current_period_end: toIsoOrNull(subscriptionCurrentPeriodEnd(sub)),
    })
    .eq("stripe_subscription_id", sub.id);
  if (error) {
    console.error("[stripe-webhook] subscriptions cancel failed:", error);
    throw new Error(error.message);
  }
}

/**
 * customer.subscription.trial_will_end（既定: トライアル終了3日前）
 * 顧客へ日本語のリマインドメールを送る。Resend 未設定時はログのみで成功扱い
 * （Webhook を 500 にすると Stripe が再送し続けるため）。
 */
async function handleTrialWillEnd(
  stripe: Stripe,
  sub: Stripe.Subscription,
): Promise<void> {
  const customerId =
    typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null;
  if (!customerId) {
    console.warn(`[stripe-webhook] trial_will_end without customer: ${sub.id}`);
    return;
  }

  let email: string | null = null;
  let customerDefaultPm: unknown = null;
  try {
    const customer = await stripe.customers.retrieve(customerId);
    if (!("deleted" in customer && customer.deleted)) {
      const c = customer as Stripe.Customer;
      email = c.email ?? null;
      customerDefaultPm = c.invoice_settings?.default_payment_method ?? null;
    }
  } catch (err) {
    console.error("[stripe-webhook] failed to retrieve customer for trial_will_end:", err);
  }
  if (!email) {
    console.warn(`[stripe-webhook] trial_will_end: no customer email for ${sub.id}`);
    return;
  }

  const item = sub.items.data[0];
  const plan = planFromPriceId(item?.price.id);
  const planLabel = plan === "pro" ? "プロ" : plan === "standard" ? "スタンダード" : "有料";
  // JPY はゼロ小数通貨のため unit_amount がそのまま円額
  const monthlyPriceJpy =
    item?.price.currency === "jpy" && typeof item.price.unit_amount === "number"
      ? item.price.unit_amount
      : null;

  const { subject, text } = buildTrialWillEndEmail({
    trialEnd: sub.trial_end,
    planLabel,
    monthlyPriceJpy,
    hasPaymentMethod: Boolean(sub.default_payment_method ?? customerDefaultPm),
    appBaseUrl: process.env.APP_BASE_URL ?? "https://laposite.vercel.app",
  });

  try {
    await sendEmail({ to: email, subject, text });
  } catch (err) {
    if (err instanceof ResendConfigError) {
      console.warn("[stripe-webhook] trial_will_end email skipped (RESEND_API_KEY 未設定)");
      return;
    }
    throw err;
  }
}

async function handleInvoicePaymentFailed(
  supabase: SupabaseClient,
  invoice: Stripe.Invoice,
): Promise<void> {
  // Stripe API バージョン変更 (basil系) で invoice.subscription は
  // invoice.parent.subscription_details.subscription へ移動した。
  const subscriptionRef = invoice.parent?.subscription_details?.subscription;
  const subscriptionId =
    typeof subscriptionRef === "string"
      ? subscriptionRef
      : subscriptionRef?.id ?? null;
  if (!subscriptionId) return;

  const { error } = await supabase
    .from("subscriptions")
    .update({ status: "past_due" })
    .eq("stripe_subscription_id", subscriptionId);
  if (error) {
    console.error("[stripe-webhook] past_due update failed:", error);
    throw new Error(error.message);
  }
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "POST のみ受け付けます" });
    return;
  }

  const secretKey = process.env.STRIPE_TEST_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secretKey || !webhookSecret || !supabaseUrl || !supabaseServiceKey) {
    res.status(500).json({
      error:
        "STRIPE_TEST_SECRET_KEY / STRIPE_WEBHOOK_SECRET / SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY のいずれかが未設定です",
    });
    return;
  }

  const stripe = new Stripe(secretKey);
  const signature = req.headers["stripe-signature"];
  const sig = Array.isArray(signature) ? signature[0] : signature;
  if (!sig) {
    res.status(400).json({ error: "Stripe-Signature ヘッダがありません" });
    return;
  }

  let event: Stripe.Event;
  try {
    const rawBody = await readRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "不明なエラー";
    console.error("[stripe-webhook] signature verification failed:", err);
    res.status(400).json({ error: `Webhook 署名検証に失敗しました: ${message}` });
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const result = await processStripeEventOnce(supabase, event, async () => {
      switch (event.type) {
        case "checkout.session.completed":
          await handleCheckoutCompleted(
            supabase,
            stripe,
            event.data.object as Stripe.Checkout.Session,
          );
          break;
        case "customer.subscription.updated":
          await handleSubscriptionUpdated(
            supabase,
            event.data.object as Stripe.Subscription,
          );
          break;
        case "customer.subscription.deleted":
          await handleSubscriptionDeleted(
            supabase,
            event.data.object as Stripe.Subscription,
          );
          break;
        case "customer.subscription.trial_will_end":
          await handleTrialWillEnd(
            stripe,
            event.data.object as Stripe.Subscription,
          );
          break;
        case "invoice.payment_failed":
          await handleInvoicePaymentFailed(
            supabase,
            event.data.object as Stripe.Invoice,
          );
          break;
        default:
          // 未対応イベントも処理済みとして記録し、再送のたびにログを増やさない
          console.info(`[stripe-webhook] unhandled event: ${event.type} id=${event.id}`);
      }
    });

    if (result === "in_progress") {
      res.status(409).json({
        received: true,
        type: event.type,
        inProgress: true,
      });
      return;
    }

    res.status(200).json({
      received: true,
      type: event.type,
      duplicate: result === "duplicate",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "不明なエラー";
    console.error("[stripe-webhook] handler failed:", err);
    // 500 を返すと Stripe が自動再送する
    res.status(500).json({ error: `イベント処理に失敗しました: ${message}` });
  }
}
