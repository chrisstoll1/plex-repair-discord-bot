export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelUnavailableError";
  }
}

export class AiAuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiAuthenticationError";
  }
}

export class AiUsageLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiUsageLimitError";
  }
}

export class AiRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiRateLimitError";
  }
}

export function isAiAuthenticationMessage(message: string): boolean {
  return /\b(?:token_expired|invalid_api_key|invalid_access_token|invalid_refresh_token|refresh_token_expired|refresh_token_reused|authentication_error)\b/i.test(message)
    || /\b(?:authentication|access|refresh|oauth) token\b[^.\n]{0,80}\b(?:expired|invalid|revoked)\b/i.test(message)
    || /\b(?:expired|invalid|revoked)\s+(?:(?:authentication|access|refresh|oauth)\s+)?token\b/i.test(message)
    || /\b(?:incorrect|invalid|missing)\s+api[ _-]?key\b/i.test(message);
}

export function isAiUsageLimitMessage(message: string): boolean {
  return /\b(?:insufficient_quota|usage_limit_reached|usage_limit_exceeded|quota_exceeded|billing_hard_limit_reached|credit_balance_too_low|spending_limit_reached)\b/i.test(message)
    || /\b(?:usage|spending|monthly|weekly|daily|plan)\s+limit\b[^.\n]{0,40}\b(?:has been\s+)?(?:reached|exceeded|exhausted|hit)\b/i.test(message)
    || /\b(?:reached|exceeded|hit)\b[^.\n]{0,40}\b(?:your\s+)?(?:(?:current|monthly|weekly|daily|plan|account|api|billing)\s+)?(?:usage\s+limit|quota|spending\s+limit)\b/i.test(message)
    || /\bquota\b[^.\n]{0,40}\b(?:has been\s+)?(?:exceeded|exhausted|reached)\b/i.test(message)
    || /\b(?:credit balance|credits)\b[^.\n]{0,40}\b(?:too low|exhausted|depleted|insufficient)\b/i.test(message)
    || /\bout of (?:credits|usage|quota)\b/i.test(message);
}

export function isAiRateLimitMessage(message: string): boolean {
  return /\b(?:rate_limit_exceeded|rate_limit_error|too_many_requests|overloaded_error)\b/i.test(message)
    || /\btoo many requests\b/i.test(message)
    || /\b429\b[^.\n]{0,40}\brate[- ]?limit(?:ed)?\b/i.test(message)
    || /\brate[- ]?limit(?:s|ed)?\b[^.\n]{0,40}\b(?:has been\s+)?(?:reached|exceeded|hit)\b/i.test(message)
    || /\b(?:reached|exceeded|hit)\b[^.\n]{0,40}\brate[- ]?limit\b/i.test(message);
}

export function classifyAiRequestError(error: unknown): unknown {
  if (
    !(error instanceof Error)
    || error instanceof AiAuthenticationError
    || error instanceof ModelUnavailableError
    || error instanceof AiUsageLimitError
    || error instanceof AiRateLimitError
  ) {
    return error;
  }
  if (isAiAuthenticationMessage(error.message)) return new AiAuthenticationError(error.message);
  if (isModelUnavailableMessage(error.message)) return new ModelUnavailableError(error.message);
  if (isAiUsageLimitMessage(error.message)) return new AiUsageLimitError(error.message);
  if (isAiRateLimitMessage(error.message)) return new AiRateLimitError(error.message);
  return error;
}

export function isModelUnavailableMessage(message: string): boolean {
  if (/\b(?:model_not_found|model_not_supported|unsupported_model|model_not_available|model_access_denied|invalid_model)\b/i.test(message)) return true;
  if (/\bmodel (?:server|service|provider|endpoint)\b/i.test(message)) return false;
  return /\bmodel(?:\s+['"`]?[-\w.:/]+['"`]?)?\s+(?:(?:is|was)\s+)?(?:not (?:found|available|supported)|unavailable|does not exist|no longer (?:available|supported)|has been (?:retired|removed))\b/i.test(message)
    || /\b(?:do not|don't|does not) have access to (?:the |this )?model\b/i.test(message)
    || /\b(?:unsupported|unknown|invalid) model\b/i.test(message);
}
