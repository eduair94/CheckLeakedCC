/**
 * WormGPT, the security-research LLM, and its one-call OSINT investigation.
 * SDK-only: the hosted server has no AI tool, so this is the one tool here
 * that mcp.checkleaked.cc does not list.
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { bool, input, mutating, oneOf, refuse, str, type ToolDef } from './shared';

export const WORMGPT_MODES = ['chat', 'investigate', 'usage', 'models'] as const;

const DESCRIPTION = [
  'WormGPT, an uncensored LLM for security research, on the same API key. Pick `mode`:',
  'chat (default) = answer `prompt` (optional `system`, `model`); with tools_enabled=true the agent runs web search and the CheckLeaked leak and OSINT tools itself; returns { answer, tools_used: [{ tool, success }] }; Plus/Pro, 1 unit of the WormGPT daily quota.',
  'investigate = an OSINT dossier on ONE subject `term` (email, username, domain, phone, IP or name; `type` hints which): the agent searches and runs the tools, then returns { report: { markdown, sources } }; Pro, 1 unit of the daily quota, can take about 3 minutes.',
  'usage = the daily quota { dailyLimit, todayUsage, dailyRemaining }. models = the model ids `model` accepts. Both free.',
  'For a single breach or OSINT lookup call that tool directly (checkleaked_leaks_search, checkleaked_osint_lookup); WormGPT is for open questions and multi-step investigations.',
].join(' ');

export function wormgptTools(api: CheckLeakedCC): ToolDef[] {
  return [
    {
      name: 'checkleaked_wormgpt_ask',
      description: DESCRIPTION,
      inputSchema: input({
        mode: oneOf(WORMGPT_MODES, 'chat (default), investigate, usage or models; see the tool description'),
        prompt: str('chat: the question (required)', { minLength: 1 }),
        system: str('chat: optional system prompt'),
        model: str('chat: model id from mode=models (default wormv5.2)'),
        tools_enabled: bool('chat: let the agent run web search and the CheckLeaked leak and OSINT tools'),
        web_search_enabled: bool('chat: allow web search'),
        term: str('investigate: the subject (required)', { minLength: 1 }),
        type: str('investigate: subject type hint (email, username, domain, phone, ip, name)'),
      }),
      annotations: mutating('Ask WormGPT'),
      handler: async (args) => {
        const tool = 'checkleaked_wormgpt_ask';
        const mode = args.mode ?? 'chat';
        if (mode === 'usage') return api.wormgpt.usage();
        if (mode === 'models') return api.wormgpt.models();
        if (mode === 'investigate') {
          if (!args.term) refuse(tool, 'mode=investigate needs `term`');
          return api.ai.investigate(args.term, { type: args.type });
        }
        if (!args.prompt) refuse(tool, 'mode=chat needs `prompt`');
        const res = await api.wormgpt.chat({
          messages: [...(args.system ? [{ role: 'system' as const, content: String(args.system) }] : []), { role: 'user' as const, content: String(args.prompt) }],
          model: args.model,
          tools_enabled: args.tools_enabled,
          web_search_enabled: args.web_search_enabled,
        });
        return {
          answer: res.choices?.[0]?.message?.content ?? '',
          tools_used: (res.tool_results || []).map((t) => ({ tool: t.tool, success: t.success })),
        };
      },
    },
  ];
}
