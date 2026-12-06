/**
 * Where findings go: the account's signed tracking webhook, and its private
 * Discord / Telegram bots (hosted server: `tools/integrations.ts`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { bool, defined, destructive, input, oneOf, refuse, routes, str, type ToolDef } from './shared';

const WEBHOOK_CONTRACT =
  'Destination: HTTPS on a public host (no private/loopback IPs). Events: `tracking.finding`, one JSON POST per monitor finding, with headers `X-CheckLeaked-Event`, `X-CheckLeaked-Delivery` (uuid) and `X-CheckLeaked-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`; verify by recomputing that HMAC with the stored secret, constant-time (`verifyWebhookSignature()` in this SDK). Retries at 2 s and 8 s on network error / 5xx / 429; auto-disabled after 20 consecutive failures. A Slack, Discord, Microsoft Teams or Google Chat webhook URL gets the finding rendered natively (format auto-detected); any other URL gets the generic signed JSON.';

const PRIVATE_BOT_CONTRACT =
  "Pro/Plus only. Bring a bot token from the Discord Developer Portal (Bot -> Reset Token) or Telegram @BotFather (/newbot); it is validated with the platform, stored encrypted (AES-256-GCM) and NEVER returned, only its last 4 chars (`token_hint`) plus the validated `bot_username` / `bot_id`. The bot runs on CheckLeaked's servers with the shared bots' commands and answers ONLY the owner's linked account, so nobody else spends the owner's credits. One bot per platform; a lapsed plan stops it. Discord bots need no privileged intents; `invite_url` adds one to a server.";

export function integrationTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_webhook_manage',
      description: `The account's single tracking webhook, which receives every monitor finding. action=get: { url, enabled, format, secret_hint (last 4 chars), fail_count, last_status, last_error, last_attempt, last_success } or null; the secret is never shown again. action=set: create or update it (\`url\` required on create); the response carries the plaintext \`secret\` ONLY on create or rotate_secret=true, store it then. action=test: send one signed test event (payload test=true, no retries, 5 per minute), returns { delivered, status, error, duration_ms }. action=delete: stop deliveries and discard the secret. ${WEBHOOK_CONTRACT}`,
      inputSchema: input(
        {
          action: oneOf(['get', 'set', 'test', 'delete'], 'get, set, test or delete'),
          url: str('set: HTTPS destination URL on a public host', { pattern: '^https://' }),
          enabled: bool('set: enable or pause deliveries (default true on create)'),
          rotate_secret: bool('set: issue a new signing secret, returned once in this response'),
          format: oneOf(
            ['auto', 'json', 'slack', 'discord', 'teams', 'google_chat'],
            'set: json = generic signed event (Zapier, Make, n8n, SIEM); slack = Block Kit; discord = embed; teams = Adaptive Card; google_chat = cardsV2; auto (default) detects it from the URL',
          ),
        },
        ['action'],
      ),
      annotations: destructive('Manage the tracking webhook'),
      handler: async (args) => {
        if (args.action === 'get') return r.get('webhook');
        if (args.action === 'test') return r.post('webhook/test', {});
        if (args.action === 'delete') return r.post('webhook/delete', {});
        if (!args.url) refuse('checkleaked_webhook_manage', 'action=set needs `url`');
        return r.post('webhook', defined(args, ['url', 'enabled', 'rotate_secret', 'format']));
      },
    },
    {
      name: 'checkleaked_private_bot_manage',
      description: `The account's private Discord / Telegram bots. action=get: per platform { state (stopped / starting / online / error), enabled, bot_username, bot_id, token_hint, last_error, last_started, invite_url } plus plan_ok, configured and max_per_platform. action=set on one \`platform\`: pass \`token\` to create or replace the bot (validated first), or \`enabled\` alone to pause (false) or resume (true) it; returns { bot }. action=delete: stop the bot and discard its token, returns { removed: true }. ${PRIVATE_BOT_CONTRACT}`,
      inputSchema: input(
        {
          action: oneOf(['get', 'set', 'delete'], 'get, set or delete'),
          platform: oneOf(['discord', 'telegram'], 'set/delete: which bot'),
          token: str('set: bot token from the Discord Developer Portal or @BotFather (validated, stored encrypted, never returned)', { minLength: 20 }),
          enabled: bool('set: pause (false) or resume (true); alone it toggles without touching the token'),
        },
        ['action'],
      ),
      annotations: destructive('Manage private bots'),
      handler: async ({ action, platform, token, enabled }) => {
        const tool = 'checkleaked_private_bot_manage';
        if (action === 'get') return r.get('private_bots');
        if (!platform) refuse(tool, `action=${action} needs \`platform\` (discord or telegram)`);
        if (action === 'delete') return r.post('private_bots/delete', { platform });
        if (token === undefined && enabled === undefined) refuse(tool, 'action=set needs `token` and/or `enabled`');
        return r.post('private_bots', { platform, ...defined({ token, enabled }) });
      },
    },
  ];
}
