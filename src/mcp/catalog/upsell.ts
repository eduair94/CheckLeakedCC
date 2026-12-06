/**
 * Where an assistant meets the plan. A refusal that a paid plan lifts carries
 * an `upgrade` block with the pricing link, so the assistant can tell the user
 * how to raise the limit. Links use the site's UTM convention
 * (`utm_source=mcp`, `utm_medium=ai`), the same as the hosted server.
 */

const SITE = 'https://checkleaked.cc';

/** A checkleaked.cc link tagged for the AI-assistant channel. */
export function mcpSiteLink(path: string, campaign: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error(`mcpSiteLink needs a site-relative path, got ${path}`);
  const url = new URL(path, SITE);
  url.searchParams.set('utm_source', 'mcp');
  url.searchParams.set('utm_medium', 'ai');
  url.searchParams.set('utm_campaign', campaign);
  return url.toString();
}

/**
 * The API's refusals that a paid plan lifts (daily searches used, a search
 * type or LeakRadar action outside the plan, the free domain-summary cap, the
 * stealer report's `plan_required`, Dehashed/GHunt plan gates, monitor slots).
 * Anything else (bad input, upstream failures, cooldowns) gets no upsell.
 */
const PLAN_REFUSAL =
  /max number of checks reached|your plan does not include|free accounts can run|^plan_required$|pro \/ plus access|not allowed for your current role|max amount of entries in tracking/i;

export function isPlanRefusal(message: unknown): boolean {
  return typeof message === 'string' && PLAN_REFUSAL.test(message.trim());
}

export const UPGRADE_NOTE =
  "The user's CheckLeaked plan sets this limit. Paid plans (Plus, Pro, or a one-time Unlock) raise the daily searches and add search types; checkleaked_site_info_get (topic=plans) lists them. Tell the user, and share the pricing link if they want more.";

/** The `upgrade` block a plan refusal carries. */
export function planUpgrade(): { pricing: string; note: string } {
  return { pricing: mcpSiteLink('/pricing', 'plan-limit'), note: UPGRADE_NOTE };
}
