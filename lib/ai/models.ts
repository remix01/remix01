/**
 * Claude models, in one place. IDs are complete as written: no date suffix.
 * Retirements: https://platform.claude.com/docs/en/about-claude/model-deprecations
 */
export const CLAUDE_SONNET = 'claude-sonnet-5-5'
export const CLAUDE_OPUS = 'claude-opus-5-6'
export const CLAUDE_HAIKU = 'claude-haiku-5-5'

/** USD per 1M tokens */
export const CLAUDE_COSTS = {
  [CLAUDE_SONNET]: { input: 2.0, output: 10.0 },
  [CLAUDE_OPUS]: { input: 4.0, output: 20.0 },
  // Prompts up to 100,000 tokens; longer ones cost five times as much
  [CLAUDE_HAIKU]: { input: 0.1, output: 0.5 },
}

const THINKING_HEADROOM = 4096

/**
 * Request parameters that depend on the model. The models above think by
 * default, thinking counts toward max_tokens, and they reject `temperature`.
 * `replyTokens` is the room for the visible reply.
 */
export function claudeParams(model: string, replyTokens: number, temperature?: number) {
  return model in CLAUDE_COSTS
    ? { model, max_tokens: replyTokens + THINKING_HEADROOM, output_config: { effort: 'low' as const } }
    : { model, max_tokens: replyTokens, temperature }
}
