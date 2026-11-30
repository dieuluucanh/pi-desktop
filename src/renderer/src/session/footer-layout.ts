/**
 * The one owner of the session footer's outer geometry (plan step 2).
 *
 * `SessionView` wraps both the built-in rail and the publisher's custom frame
 * in this region; the content itself stays geometry-free. Every class lives
 * here as a literal so Tailwind v4's scanner sees it. `overflow-x-auto` is
 * intentional: custom frames keep their `whitespace-pre` lines, so clipping
 * horizontally would hide text that has no wrapping fallback. The built-in
 * rail wraps/truncates its columns and needs no horizontal bar in normal use.
 */

import type { ReactNode } from "react";

import type { ContributionView } from "../../../shared/extension-contributions-view";
import {
  contextUsageText,
  modelLineText,
  pwdLineText,
  usageStatsText,
  type FooterFacts,
} from "./footer-text";

/** Stable hook for the bounded footer region (distinct from the content rail). */
export const SESSION_FOOTER_REGION_TEST_ID = "session-footer-region";

/** The fixed 40px viewport; border classes for the custom frame are added at the call site. */
export const SESSION_FOOTER_REGION_CLASS =
  "mt-1 h-10 max-h-10 min-h-0 shrink-0 overflow-y-auto overflow-x-auto px-3 pb-1";

/**
 * The empty-rail guard, shared with `SessionFooter` so adding the fixed region
 * never leaves a blank 40px strip while the session is idle. `homeDir` is not
 * needed: it changes how a present `cwd` is displayed, never whether the pwd
 * column exists. This mirrors the component's guard exactly, including
 * treating a falsy `widgets` node as no content.
 */
export function hasSessionFooterContent(
  facts: FooterFacts,
  statuses?: Record<string, string>,
  rows?: ContributionView[],
  widgets?: ReactNode,
): boolean {
  const pwd = pwdLineText(facts);
  const stats = usageStatsText(facts);
  const context = contextUsageText(facts.context ?? null, facts.auto?.compaction === true);
  const model = modelLineText(facts.modelId ?? null, facts.thinking ?? null);
  const entries = Object.entries(statuses ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return Boolean(
    pwd || stats || context || model || entries.length > 0 || (rows && rows.length > 0) || widgets,
  );
}
