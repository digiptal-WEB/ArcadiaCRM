// ============================================================
// POST /api/public/diagnostic — AI diagnostic for digiptal.com
//
// Unauthenticated by design (a website form), so it is fenced by a CORS
// allow-list, strict validation, a honeypot and daily limits stored in
// Postgres. CORS alone does not stop non-browser callers: the limits do.
//
// Responses carry machine-readable codes; the website owns the copy.
//   200 { ok: true, plan }   plan is null when the lead was saved but
//                            the AI failed
//   400 / 403 / 413 / 429 / 500 / 503 { ok: false, error }
// ============================================================

import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAiConfig } from '@/lib/ai/config'
import { AiError } from '@/lib/ai/types'
import { logAiUsage } from '@/lib/ai/usage'
import { DIAGNOSTIC_MODEL, generateDiagnostic } from '@/lib/diagnostic/generate'
import {
  exceededLimit,
  hashIdentifier,
  saveFailure,
  saveLead,
  savePlan,
  type SavedLead,
} from '@/lib/diagnostic/save'
import { parseDiagnosticRequest, type DiagnosticPlan } from '@/lib/diagnostic/schema'
import { getClientIp } from '@/lib/rate-limit'

export const maxDuration = 120

const MAX_BODY_CHARS = 20_000

const PRODUCTION_ORIGINS = new Set(['https://digiptal.com', 'https://www.digiptal.com'])
/** Firebase Hosting preview channels of the website project. */
const PREVIEW_ORIGIN = /^https:\/\/digiptal-fce92--[a-z0-9-]+\.web\.app$/
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/

function isAllowedOrigin(origin: string | null): origin is string {
  if (!origin) return false
  return (
    PRODUCTION_ORIGINS.has(origin) ||
    PREVIEW_ORIGIN.test(origin) ||
    (process.env.NODE_ENV !== 'production' && LOCAL_ORIGIN.test(origin))
  )
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

export async function OPTIONS(request: Request) {
  const origin = request.headers.get('origin')
  if (!isAllowedOrigin(origin)) return new NextResponse(null, { status: 403 })
  return new NextResponse(null, { status: 204, headers: corsHeaders(origin) })
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  if (!isAllowedOrigin(origin)) {
    return NextResponse.json({ ok: false, error: 'forbidden_origin' }, { status: 403 })
  }
  const headers = corsHeaders(origin)
  const fail = (error: string, status: number, extra: Record<string, unknown> = {}) =>
    NextResponse.json({ ok: false, error, ...extra }, { status, headers })
  const succeed = (plan: DiagnosticPlan | null) =>
    NextResponse.json({ ok: true, plan }, { headers })

  // Also the kill switch: remove the variable to turn the feature off.
  const accountId = process.env.WEB_DIAGNOSTIC_ACCOUNT_ID
  if (!accountId) return fail('not_configured', 503)

  const text = await request.text().catch(() => '')
  if (text.length > MAX_BODY_CHARS) return fail('too_large', 413)
  let body: unknown = null
  try {
    body = JSON.parse(text)
  } catch {
    return fail('invalid', 400, { fields: ['body'] })
  }

  const parsed = parseDiagnosticRequest(body)
  // Look successful to the bot, without saving or spending anything.
  if (parsed.kind === 'bot') return succeed(null)
  if (parsed.kind === 'invalid') return fail('invalid', 400, { fields: parsed.fields })
  const input = parsed.value

  const db = supabaseAdmin()
  let saved: SavedLead
  try {
    const hashes = {
      phone: hashIdentifier('phone', input.lead.telefono),
      ip: hashIdentifier('ip', getClientIp(request)),
    }
    if (await exceededLimit(db, accountId, hashes.phone, hashes.ip)) {
      return fail('limit', 429)
    }
    saved = await saveLead(db, accountId, input, hashes)
  } catch (err) {
    console.error('[diagnostic] could not save lead:', err)
    return fail('internal', 500)
  }

  // From here on the lead is safe: any failure still answers 200.
  try {
    // The WhatsApp bot's master switch doesn't govern this form.
    const config = await loadAiConfig(db, accountId, { requireActive: false })
    if (!config || config.provider !== 'anthropic') {
      throw new AiError('An Anthropic key is required', { code: 'not_configured' })
    }
    const { plan, interno, usage } = await generateDiagnostic(config.apiKey, input.answers)
    await Promise.all([
      savePlan(db, saved, plan, interno),
      logAiUsage(db, {
        accountId,
        conversationId: null,
        mode: 'diagnostic',
        provider: 'anthropic',
        model: DIAGNOSTIC_MODEL,
        usage,
      }),
    ])
    return succeed(plan)
  } catch (err) {
    console.error('[diagnostic] generation failed:', err)
    await saveFailure(db, saved, err instanceof AiError ? err.code : 'unknown')
    return succeed(null)
  }
}
