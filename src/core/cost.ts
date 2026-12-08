/**
 * Rough dollar estimates of what a run's tokens would cost at Anthropic's API list prices.
 * Claude Code runs on a subscription, so this is a yardstick, not a bill: it exists to make
 * "48k tokens" mean something next to "12 tool calls". Prices are per million tokens.
 */

export interface ModelPrice {
  /** Uncached input tokens. */
  input: number;
  output: number;
  /** Cache reads in dollars per million tokens; 0.1× the input rate when the model's pricing doesn't list one. */
  read?: number;
  /** Rates for prompts above `over` tokens, when the model's pricing tiers by prompt size. */
  long?: { over: number; input: number; output: number };
}

const PRICES: Record<string, ModelPrice> = {
  // Current models.
  'claude-fable-5-2': { input: 8, output: 40, read: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, read: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, read: 0.25 },
  'claude-mythos-5-1': { input: 10, output: 50, read: 0.25 },
  'claude-fable-5': { input: 10, output: 50, read: 1 },
  'claude-mythos-5': { input: 10, output: 50, read: 1 },
  'claude-opus-5-5': { input: 4, output: 20, read: 0.2 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5-5': { input: 2, output: 10, read: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { over: 100_000, input: 0.5, output: 2.5 } },
  'claude-haiku-4-5': { input: 1, output: 5 },
  // Older models, still common in transcripts from earlier runs. Keys are the forms the dated
  // ids in transcripts normalize to: claude-sonnet-4-20250514 → claude-sonnet-4.
  'claude-opus-4-5': { input: 5, output: 25 },
  'claude-opus-4-1': { input: 15, output: 75 },
  'claude-opus-4': { input: 15, output: 75 },
  'claude-sonnet-4-5': { input: 3, output: 15 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'claude-3-7-sonnet': { input: 3, output: 15 },
  'claude-3-5-sonnet': { input: 3, output: 15 },
  'claude-3-sonnet': { input: 3, output: 15 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
  'claude-3-opus': { input: 15, output: 75 },
  'claude-3-haiku': { input: 0.25, output: 1.25 },
};

/** Transcripts carry dated ids ("claude-sonnet-4-5-20250929") and context suffixes ("[1m]"); both are stripped. */
export function normalizeModel(model: string): string {
  return model.toLowerCase().replace(/\[1m\]$/, '').replace(/-20\d{6}$/, '');
}

export function priceFor(model: string | undefined): ModelPrice | undefined {
  if (!model) return undefined;
  return PRICES[normalizeModel(model)];
}

export interface Usage {
  input: number;
  /** Cache writes at the default 5-minute duration. */
  cacheCreation5m: number;
  /** Cache writes at the 1-hour duration. */
  cacheCreation1h: number;
  cacheRead: number;
  output: number;
}

/**
 * What one message's usage would cost, or undefined when its model is not priced.
 * Cache reads and writes are priced per token at their multipliers of the input rate.
 */
export function messageCost(model: string | undefined, usage: Usage): number | undefined {
  const price = priceFor(model);
  if (!price) return undefined;
  // Every prompt-side token counts toward a tiered model's prompt-size threshold.
  const prompt = usage.input + usage.cacheRead + usage.cacheCreation5m + usage.cacheCreation1h;
  const tier = price.long && prompt > price.long.over ? price.long : price;
  const read = price.read ?? tier.input * 0.1;
  const millions = 1_000_000;
  return (
    (usage.input * tier.input +
      usage.cacheRead * read +
      // Cache writes cost 1.25× the input rate for 5 minutes and 2× for an hour.
      (usage.cacheCreation5m * 1.25 + usage.cacheCreation1h * 2) * tier.input +
      usage.output * tier.output) /
    millions
  );
}
