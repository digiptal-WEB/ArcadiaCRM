import { normalizeUsage, toNetworkError } from '@/lib/ai/providers/shared'
import { AiError, type AiUsage } from '@/lib/ai/types'
import { buildDiagnosticSystemPrompt, buildDiagnosticUserMessage } from './prompt'
import {
  PLAN_JSON_SCHEMA,
  parsePlan,
  type DiagnosticAnswers,
  type DiagnosticInternal,
  type DiagnosticPlan,
} from './schema'

// Separate from `generateReply`: that path is tuned for short WhatsApp
// replies (1 024 tokens, 30 s) and returns plain text.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_VERSION = '2026-10-21'
export const DIAGNOSTIC_MODEL = 'claude-sonnet-5-6'

/** Includes thinking tokens, hence well above the ~2k the plan needs. */
const MAX_TOKENS = 12_000
/** Whole budget, inside the route's 120 s `maxDuration`. */
const DEADLINE_MS = 100_000
/** Don't start a retry that has little chance of finishing. */
const MIN_RETRY_MS = 45_000

interface AnthropicMessage {
  stop_reason?: string
  content?: { type?: string; text?: string }[]
  usage?: { input_tokens?: number; output_tokens?: number }
}

export interface GeneratedDiagnostic {
  plan: DiagnosticPlan
  interno: DiagnosticInternal
  usage: AiUsage | null
}

async function requestPlan(
  apiKey: string,
  answers: DiagnosticAnswers,
  timeoutMs: number,
): Promise<GeneratedDiagnostic> {
  let res: Response
  try {
    res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: DIAGNOSTIC_MODEL,
        max_tokens: MAX_TOKENS,
        system: buildDiagnosticSystemPrompt(),
        messages: [{ role: 'user', content: buildDiagnosticUserMessage(answers) }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: PLAN_JSON_SCHEMA },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err)
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    console.error(`[diagnostic] provider HTTP ${res.status}:`, detail.slice(0, 500))
    throw new AiError(`Anthropic HTTP ${res.status}`, {
      code: res.status === 429 || res.status >= 500 ? 'provider_busy' : 'provider_rejected',
    })
  }

  let data: AnthropicMessage
  try {
    data = (await res.json()) as AnthropicMessage
  } catch (err) {
    throw toNetworkError(err)
  }

  // The JSON is only guaranteed to match the schema on `end_turn`.
  if (data.stop_reason !== 'end_turn') {
    throw new AiError(`Stopped with ${data.stop_reason}`, {
      code: data.stop_reason === 'refusal' ? 'refusal' : 'incomplete',
    })
  }

  const text = (data.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
  let raw: unknown = null
  try {
    raw = JSON.parse(text)
  } catch {
    // Falls through to the `incomplete` error below.
  }
  const parsed = parsePlan(raw)
  if (!parsed) throw new AiError('Plan did not validate', { code: 'incomplete' })

  return {
    ...parsed,
    usage: normalizeUsage({
      prompt: data.usage?.input_tokens,
      completion: data.usage?.output_tokens,
    }),
  }
}

/** Generate the plan, retrying once on transient failures if time allows. */
export async function generateDiagnostic(
  apiKey: string,
  answers: DiagnosticAnswers,
): Promise<GeneratedDiagnostic> {
  const deadline = Date.now() + DEADLINE_MS
  try {
    return await requestPlan(apiKey, answers, DEADLINE_MS)
  } catch (err) {
    const remaining = deadline - Date.now()
    const transient =
      err instanceof AiError &&
      ['provider_busy', 'incomplete', 'network_error'].includes(err.code)
    if (!transient || remaining < MIN_RETRY_MS) throw err
    return requestPlan(apiKey, answers, remaining)
  }
}
