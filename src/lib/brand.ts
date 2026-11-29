/**
 * ブランド名の単一定義。
 *
 * 表示ブランドは "LapoSite"。
 * 名称変更が決まった際はこの定数だけを差し替えれば、
 * このファイルを参照している箇所（料金ページ等）に反映される。
 *
 * 内部識別子は段階移行のため従来名を維持する。
 */
export const BRAND_NAME = "LapoSite";

import { resolveTrialDays } from "./trial-config.js";

/**
 * 有料プランの無料トライアル日数（表示用）。
 * サーバー側の Checkout は env `TRIAL_DAYS`、表示は `VITE_TRIAL_DAYS` で上書き可能（既定 14）。
 * 両者は同じ値に揃えること。
 */
export const TRIAL_PERIOD_DAYS = resolveTrialDays(
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_TRIAL_DAYS,
);
