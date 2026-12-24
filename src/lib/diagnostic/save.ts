import { createHmac } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  addContactTags,
  findOrCreateContact,
  resolveAuditUserId,
} from '@/lib/api/v1/contacts'
import { answerLines } from './prompt'
import type { DiagnosticInput, DiagnosticInternal, DiagnosticPlan } from './schema'

export const DIAGNOSTIC_TAG = 'Diagnóstico IA'

/**
 * Limits per rolling 24 h, counted in Postgres because the in-memory
 * limiter resets with every serverless instance. `account` caps the
 * daily AI spend a public form can cause.
 */
export const DAILY_LIMITS = { phone: 3, ip: 5, account: 100 } as const

/** Keyed hash, so the stored value can't be reversed by enumeration. */
export function hashIdentifier(kind: 'phone' | 'ip', value: string): string {
  const secret = process.env.ENCRYPTION_KEY
  if (!secret) throw new Error('ENCRYPTION_KEY is not set')
  return createHmac('sha256', secret).update(`diagnostic:${kind}:${value}`).digest('hex')
}

/** Returns which limit is exhausted, or null. Throws if it can't tell. */
export async function exceededLimit(
  db: SupabaseClient,
  accountId: string,
  phoneHash: string,
  ipHash: string,
): Promise<keyof typeof DAILY_LIMITS | null> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const base = () =>
    db
      .from('web_diagnostics')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .gte('created_at', since)

  const [phone, ip, account] = await Promise.all([
    base().eq('phone_hash', phoneHash),
    base().eq('ip_hash', ipHash),
    base(),
  ])
  for (const r of [phone, ip, account]) if (r.error) throw r.error

  if ((phone.count ?? 0) >= DAILY_LIMITS.phone) return 'phone'
  if ((ip.count ?? 0) >= DAILY_LIMITS.ip) return 'ip'
  if ((account.count ?? 0) >= DAILY_LIMITS.account) return 'account'
  return null
}

function leadNote(input: DiagnosticInput): string {
  const { lead, utm, answers } = input
  const origen = [utm.source, utm.medium, utm.campaign].filter(Boolean).join(' / ')
  return [
    'DIAGNÓSTICO IA · digiptal.com/diagnostico',
    'Datos escritos por la persona en la web; el teléfono no está verificado.',
    '',
    `Nombre: ${lead.nombre}`,
    `Correo: ${lead.correo}`,
    `WhatsApp: ${lead.telefono}`,
    ...(origen ? [`Origen: ${origen}`] : []),
    '',
    'RESPUESTAS',
    ...answerLines(answers).map(([label, value]) => `${label}: ${value}`),
  ].join('\n')
}

function planNote(plan: DiagnosticPlan, interno: DiagnosticInternal): string {
  return [
    `PRIORIDAD COMERCIAL: ${interno.prioridad.toUpperCase()}. ${interno.motivo}`,
    '',
    'PRIMER MENSAJE SUGERIDO',
    interno.guion,
    '',
    'PLAN QUE RECIBIÓ',
    `Cuello de botella: ${plan.cuello.titulo}`,
    ...plan.prioridades.map((p, i) => `${i + 1}. ${p.titulo}`),
    `Servicios recomendados: ${plan.servicios.map((s) => s.id).join(', ') || 'ninguno'}`,
  ].join('\n')
}

export interface SavedLead {
  diagnosticId: string
  noteId: string | null
  note: string
}

/**
 * Persist the lead before the AI runs. The contact and the diagnostic
 * row are mandatory; the note and tag are best-effort, since the row
 * already holds every answer.
 *
 * An existing contact is never modified: the phone is unverified, so
 * anyone could type someone else's number.
 */
export async function saveLead(
  db: SupabaseClient,
  accountId: string,
  input: DiagnosticInput,
  hashes: { phone: string; ip: string },
): Promise<SavedLead> {
  const userId = await resolveAuditUserId(db, accountId)
  const { id: contactId } = await findOrCreateContact(db, accountId, userId, {
    phone: input.lead.telefono,
    name: input.lead.nombre,
    email: input.lead.correo,
    company: input.answers.empresa,
  })

  const { data: row, error } = await db
    .from('web_diagnostics')
    .insert({
      account_id: accountId,
      contact_id: contactId,
      answers: { ...input.answers, nombre: input.lead.nombre, correo: input.lead.correo },
      utm: input.utm,
      phone_hash: hashes.phone,
      ip_hash: hashes.ip,
      consent_at: new Date().toISOString(),
    })
    .select('id')
    .single()
  if (error || !row) throw error ?? new Error('web_diagnostics insert returned no row')

  const note = leadNote(input)
  const { data: noteRow, error: noteError } = await db
    .from('contact_notes')
    .insert({ account_id: accountId, contact_id: contactId, user_id: userId, note_text: note })
    .select('id')
    .single()
  if (noteError) console.error('[diagnostic] note insert failed:', noteError)

  try {
    await addContactTags(db, accountId, userId, contactId, [DIAGNOSTIC_TAG])
  } catch (err) {
    console.error('[diagnostic] tagging failed:', err)
  }

  return {
    diagnosticId: row.id as string,
    noteId: (noteRow?.id as string | undefined) ?? null,
    note,
  }
}

/** Best-effort: the visitor already has their plan at this point. */
export async function savePlan(
  db: SupabaseClient,
  saved: SavedLead,
  plan: DiagnosticPlan,
  interno: DiagnosticInternal,
): Promise<void> {
  const { error } = await db
    .from('web_diagnostics')
    .update({
      status: 'completed',
      plan: { ...plan, interno },
      completed_at: new Date().toISOString(),
    })
    .eq('id', saved.diagnosticId)
  if (error) console.error('[diagnostic] plan update failed:', error)

  if (!saved.noteId) return
  const { error: noteError } = await db
    .from('contact_notes')
    .update({ note_text: `${planNote(plan, interno)}\n\n${saved.note}` })
    .eq('id', saved.noteId)
  if (noteError) console.error('[diagnostic] note update failed:', noteError)
}

export async function saveFailure(
  db: SupabaseClient,
  saved: SavedLead,
  code: string,
): Promise<void> {
  const { error } = await db
    .from('web_diagnostics')
    .update({ status: 'failed', error_code: code, completed_at: new Date().toISOString() })
    .eq('id', saved.diagnosticId)
  if (error) console.error('[diagnostic] failure update failed:', error)
}
