import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useOrganizationContext } from "./OrganizationContext.js";
import { useAuth } from "./AuthContext.js";
import { getSupabaseClient, hasSupabaseEnv } from "../infra/supabase-client.js";
import type { PlanId } from "../lib/stripe.js";

export type SubscriptionLimits = {
  maxProjects: number | null;
  maxTasks: number | null;
};

export type SubscriptionContextValue = {
  plan: PlanId;
  /** Stripe 側の状態（trialing / active など）。Stripe 未契約なら null。 */
  subscriptionStatus: string | null;
  limits: SubscriptionLimits;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  planPeriodEnd: string | null;
  loading: boolean;
  canCreateProject: (currentCount: number) => boolean;
  canAddTask: (currentCount: number) => boolean;
};

const PLAN_LIMITS: Record<PlanId, SubscriptionLimits> = {
  free: { maxProjects: 1, maxTasks: 20 },
  standard: { maxProjects: null, maxTasks: null },
  pro: { maxProjects: null, maxTasks: null },
};

const SubscriptionContext = createContext<SubscriptionContextValue>({
  plan: "free",
  subscriptionStatus: null,
  limits: PLAN_LIMITS.free,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  planPeriodEnd: null,
  loading: true,
  canCreateProject: () => false,
  canAddTask: () => false,
});

/**
 * Map legacy Organization plan values to the new PlanId type.
 * Organizations created before Stripe integration use "trial"/"basic"/"pro".
 */
function normalizePlan(raw: string | undefined | null): PlanId {
  if (raw === "standard" || raw === "pro") return raw;
  if (raw === "basic") return "standard"; // legacy mapping
  return "free"; // trial + unknown → free
}

export type StripeSubscriptionRow = {
  plan: string | null;
  status: string | null;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
};

/** Stripe サブスクリプションで機能を開放する状態（past_due は Stripe 再試行中の猶予） */
const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);

/**
 * organizations.plan（旧来）と public.subscriptions（Stripe Webhook が更新）を合成して
 * 実効プランを決める。Stripe 側が有効（trialing 含む）ならそちらを優先する。
 */
export function resolveEffectivePlan(
  orgPlanRaw: string | undefined | null,
  sub: StripeSubscriptionRow | null | undefined,
): PlanId {
  if (
    sub &&
    sub.status &&
    ENTITLED_STATUSES.has(sub.status) &&
    (sub.plan === "standard" || sub.plan === "pro")
  ) {
    return sub.plan;
  }
  return normalizePlan(orgPlanRaw);
}

function useStripeSubscriptionRow(): {
  row: StripeSubscriptionRow | null;
  loading: boolean;
} {
  const { user } = useAuth();
  const [row, setRow] = useState<StripeSubscriptionRow | null>(null);
  const [loading, setLoading] = useState(false);
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId || !hasSupabaseEnv()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 未認証時のリセット
      setRow(null);
      setLoading(false);
      return;
    }
    let disposed = false;
    setLoading(true);
    void (async () => {
      try {
        const client = await getSupabaseClient();
        const { data, error } = await client
          .from("subscriptions")
          .select("plan,status,current_period_end,stripe_customer_id,stripe_subscription_id")
          .eq("user_id", userId)
          .maybeSingle();
        if (disposed) return;
        if (error) {
          console.error("subscriptions fetch failed:", error);
          setRow(null);
        } else {
          setRow((data as StripeSubscriptionRow | null) ?? null);
        }
      } catch (err) {
        if (!disposed) {
          console.error("subscriptions fetch failed:", err);
          setRow(null);
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [userId]);

  return { row, loading };
}

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const { organization, loading: orgLoading } = useOrganizationContext();
  const { row: stripeRow, loading: subLoading } = useStripeSubscriptionRow();
  const loading = orgLoading || subLoading;

  const value = useMemo<SubscriptionContextValue>(() => {
    // Internal company use: treat Supabase-authenticated users as having full access
    const plan =
      hasSupabaseEnv() && !organization
        ? "pro"
        : resolveEffectivePlan(organization?.plan, stripeRow);
    const limits = PLAN_LIMITS[plan];

    const canCreateProject = (currentCount: number): boolean => {
      if (limits.maxProjects === null) return true;
      return currentCount < limits.maxProjects;
    };

    const canAddTask = (currentCount: number): boolean => {
      if (limits.maxTasks === null) return true;
      return currentCount < limits.maxTasks;
    };

    return {
      plan,
      subscriptionStatus: stripeRow?.status ?? null,
      limits,
      stripeCustomerId:
        stripeRow?.stripe_customer_id ?? organization?.stripeCustomerId ?? null,
      stripeSubscriptionId:
        stripeRow?.stripe_subscription_id ?? organization?.stripeSubscriptionId ?? null,
      planPeriodEnd: stripeRow?.current_period_end ?? organization?.planPeriodEnd ?? null,
      loading,
      canCreateProject,
      canAddTask,
    };
  }, [organization, stripeRow, loading]);

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

export function useSubscriptionContext(): SubscriptionContextValue {
  return useContext(SubscriptionContext);
}
