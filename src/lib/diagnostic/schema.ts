// ============================================================
// Public AI diagnostic (digiptal.com/diagnostico): request validation
// and the shape of the AI plan.
//
// The option values below are a contract with the website
// (`digiptal/src/data/diagnostico.ts`) — change both together.
// ============================================================

import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'

export const SECTORES: Record<string, string> = {
  'clinicas-premium': 'Salud, estética y turismo médico',
  'real-estate': 'Inmobiliarias y desarrollos',
  educacion: 'Educación y universidades',
  'servicios-b2b': 'Servicios B2B y consultoría',
  fintech: 'Fintech y banca privada',
  hospitality: 'Hoteles y turismo',
  comercio: 'Comercio y tiendas en línea',
  otro: 'Otro modelo de negocio',
}

export const FACTURACION: Record<string, string> = {
  'under-15m': 'Menos de $15M COP / < $4K USD',
  '15m-50m': '$15M – $50M COP / $4K – $12K USD',
  '50m-150m': '$50M – $150M COP / $12K – $38K USD',
  '150m-500m': '$150M – $500M COP / $38K – $120K USD',
  'gt-500m': 'Más de $500M COP / > $120K USD',
}

export const CANALES: Record<string, string> = {
  referidos: 'Referidos',
  'redes-organico': 'Redes sociales (orgánico)',
  'anuncios-meta': 'Anuncios en Facebook o Instagram',
  'anuncios-google': 'Anuncios en Google',
  'buscadores-seo': 'Búsquedas en Google (SEO)',
  prospeccion: 'Prospección directa',
  'local-fisico': 'Local físico',
  ninguno: 'Aún no llegan clientes de forma constante',
}

export const INVERSION: Record<string, string> = {
  nada: 'No invierte en pauta',
  'under-1m': 'Menos de $1M COP / < $250 USD',
  '1m-4m': '$1M – $4M COP / $250 – $1K USD',
  '4m-12m': '$4M – $12M COP / $1K – $3K USD',
  'gt-12m': 'Más de $12M COP / > $3K USD',
}

export const TIEMPO_RESPUESTA: Record<string, string> = {
  minutos: 'En minutos',
  'pocas-horas': 'En 1 a 4 horas',
  'mismo-dia': 'El mismo día',
  'dia-siguiente': 'Al día siguiente o más',
  'no-se': 'No lo mide',
}

export interface DiagnosticAnswers {
  empresa: string
  oferta: string
  sector: string
  ubicacion: string
  facturacion: string
  clienteIdeal: string
  canales: string[]
  inversion: string
  procesoVenta: string
  tiempoRespuesta: string
  intentos: string
  meta: string
  freno: string
}

export interface DiagnosticLead {
  nombre: string
  telefono: string
  correo: string
}

export interface DiagnosticInput {
  answers: DiagnosticAnswers
  lead: DiagnosticLead
  utm: { source: string; medium: string; campaign: string }
}

export type ParseResult =
  | { kind: 'ok'; value: DiagnosticInput }
  | { kind: 'bot' }
  | { kind: 'invalid'; fields: string[] }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Trim, normalize newlines and drop other control characters. */
function clean(v: unknown): string {
  if (typeof v !== 'string') return ''
  return v
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .trim()
}

const hasOption = (options: object, v: string) =>
  Object.prototype.hasOwnProperty.call(options, v)

/** Free-text limits, `[min, max]` characters. Mirrored on the website. */
const TEXT_LIMITS = {
  empresa: [2, 100],
  oferta: [15, 800],
  ubicacion: [2, 80],
  clienteIdeal: [15, 800],
  procesoVenta: [15, 800],
  intentos: [3, 800],
  meta: [10, 800],
  freno: [10, 800],
} as const

export function parseDiagnosticRequest(body: unknown): ParseResult {
  if (!isRecord(body)) return { kind: 'invalid', fields: ['body'] }

  // Honeypot: hidden on the page, so only a bot fills it in.
  if (clean(body.sitio_web) !== '') return { kind: 'bot' }

  const a = isRecord(body.answers) ? body.answers : {}
  const l = isRecord(body.lead) ? body.lead : {}
  const u = isRecord(body.utm) ? body.utm : {}
  const invalid: string[] = []

  const text = (key: keyof typeof TEXT_LIMITS): string => {
    const value = clean(a[key])
    const [min, max] = TEXT_LIMITS[key]
    if (value.length < min || value.length > max) invalid.push(key)
    return value
  }
  const option = (key: string, options: Record<string, string>): string => {
    const value = clean(a[key])
    if (!hasOption(options, value)) invalid.push(key)
    return value
  }

  const canales = Array.isArray(a.canales)
    ? [...new Set(a.canales.map(clean))]
    : []
  if (canales.length === 0 || canales.some((c) => !hasOption(CANALES, c))) {
    invalid.push('canales')
  }

  const answers: DiagnosticAnswers = {
    empresa: text('empresa'),
    oferta: text('oferta'),
    sector: option('sector', SECTORES),
    ubicacion: text('ubicacion'),
    facturacion: option('facturacion', FACTURACION),
    clienteIdeal: text('clienteIdeal'),
    canales,
    inversion: option('inversion', INVERSION),
    procesoVenta: text('procesoVenta'),
    tiempoRespuesta: option('tiempoRespuesta', TIEMPO_RESPUESTA),
    intentos: text('intentos'),
    meta: text('meta'),
    freno: text('freno'),
  }

  const nombre = clean(l.nombre).replace(/\s+/g, ' ')
  if (nombre.length < 2 || nombre.length > 80) invalid.push('nombre')

  const correo = clean(l.correo).toLowerCase()
  if (correo.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) {
    invalid.push('correo')
  }

  const digits = parseInternationalPhone(clean(l.telefono))
  if (!digits) invalid.push('telefono')

  // Ley 1581: explicit authorization, never inferred.
  if (body.consent !== true) invalid.push('consent')

  if (invalid.length > 0 || !digits) return { kind: 'invalid', fields: invalid }

  return {
    kind: 'ok',
    value: {
      answers,
      lead: { nombre, correo, telefono: `+${digits}` },
      utm: {
        source: clean(u.source).slice(0, 120),
        medium: clean(u.medium).slice(0, 120),
        campaign: clean(u.campaign).slice(0, 120),
      },
    },
  }
}

// ------------------------------------------------------------
// AI plan
// ------------------------------------------------------------

/**
 * Services the model may recommend. It only ever returns ids: titles
 * and prices are rendered by the website from its own catalog, so the
 * model can never invent a price. `inversion` helps it match the
 * recommendation to the size of the business.
 */
export const SERVICIOS: Record<string, { uso: string; inversion: 'baja' | 'media' | 'alta' }> = {
  'branding-identidad': {
    uso: 'Identidad de marca: la imagen se ve genérica o no transmite el valor del negocio.',
    inversion: 'media',
  },
  'desarrollo-web-alta-gama': {
    uso: 'Sitio web profesional: no tiene web, o es lenta, anticuada o no convierte.',
    inversion: 'media',
  },
  'tiendas-ecommerce': {
    uso: 'Tienda en línea: vende productos y necesita catálogo, carrito y pagos.',
    inversion: 'media',
  },
  'micro-saas-sistemas-web': {
    uso: 'Sistema web a medida: reservas, cotizadores, boletería o procesos internos manuales.',
    inversion: 'alta',
  },
  'pauta-publicitaria-ads': {
    uso: 'Gestión de anuncios en Meta, Google y TikTok: falta demanda o la pauta actual no rinde. La inversión en anuncios se paga aparte.',
    inversion: 'media',
  },
  'creativos-copywriting': {
    uso: 'Creativos y textos publicitarios: los anuncios atraen curiosos o el mensaje no se entiende.',
    inversion: 'baja',
  },
  'contenido-redes-sociales': {
    uso: 'Contenido orgánico y comunidad: redes abandonadas o sin estrategia.',
    inversion: 'baja',
  },
  'asistente-ia-whatsapp': {
    uso: 'Asistente de IA en WhatsApp 24/7: ya llegan interesados, pero se pierden por respuestas lentas o falta de filtro y seguimiento.',
    inversion: 'baja',
  },
  'analitica-tracking-roas': {
    uso: 'Analítica y medición: no sabe qué canal trae las ventas.',
    inversion: 'baja',
  },
  'pack-fundacion-digital': {
    uso: 'Paquete marca + web + analítica: negocio que lanza o renueva toda su base digital.',
    inversion: 'media',
  },
  'pack-traccion-comercial': {
    uso: 'Paquete pauta + creativos + contenido: ya tiene buena vitrina y necesita demanda constante.',
    inversion: 'alta',
  },
  'pack-automatizacion-escala': {
    uso: 'Paquete de automatización: mucho volumen de mensajes y un equipo que no da abasto.',
    inversion: 'media',
  },
  'plan-crecimiento-360': {
    uso: 'Plan integral mensual: negocio consolidado que necesita demanda, vitrina y cierre a la vez.',
    inversion: 'alta',
  },
}

export interface DiagnosticPlan {
  resumen: string
  cuello: { titulo: string; explicacion: string }
  causas: string[]
  prioridades: { titulo: string; porque: string; como: string; impacto: 'alto' | 'medio' }[]
  dias30: string[]
  dias60: string[]
  dias90: string[]
  metricas: { nombre: string; medicion: string; frecuencia: 'semanal' | 'mensual' }[]
  servicios: { id: string; razon: string; momento: 'ahora' | 'despues' }[]
}

/** For the sales team only — never sent to the visitor. */
export interface DiagnosticInternal {
  prioridad: 'alta' | 'media' | 'baja'
  motivo: string
  guion: string
}

const str = (description: string) => ({ type: 'string', description })
const list = (description: string) => ({
  type: 'array',
  description,
  items: { type: 'string' },
})
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

// Every list item ends in a short enum on purpose: the API docs warn
// that arrays can stop after one item when an item ends in long text.
export const PLAN_JSON_SCHEMA = obj({
  resumen: str('2 o 3 frases que demuestran que se entendió el negocio.'),
  cuello: obj({
    titulo: str('El cuello de botella principal en menos de 12 palabras.'),
    explicacion: str('Por qué es el principal, apoyado en lo que dijo la persona. 2 a 4 frases.'),
  }),
  causas: list('2 o 3 causas probables, una frase cada una.'),
  prioridades: {
    type: 'array',
    description: 'Exactamente 3, en orden de importancia.',
    items: obj({
      titulo: str('Acción en menos de 10 palabras.'),
      porque: str('Una o dos frases.'),
      como: str('Cómo hacerlo, concreto y aplicable por su cuenta. 2 a 4 frases.'),
      impacto: { type: 'string', enum: ['alto', 'medio'] },
    }),
  },
  dias30: list('3 o 4 tareas para los días 1 a 30.'),
  dias60: list('2 a 4 tareas para los días 31 a 60.'),
  dias90: list('2 a 4 tareas para los días 61 a 90.'),
  metricas: {
    type: 'array',
    description: '3 métricas.',
    items: obj({
      nombre: str('Nombre corto.'),
      medicion: str('Cómo medirla de forma sencilla, en una frase.'),
      frecuencia: { type: 'string', enum: ['semanal', 'mensual'] },
    }),
  },
  servicios: {
    type: 'array',
    description: 'De 1 a 3 servicios que atacan el cuello de botella, el más importante primero.',
    items: obj({
      id: { type: 'string', enum: Object.keys(SERVICIOS) },
      razon: str('Por qué encaja con este caso, en una o dos frases. Sin precios.'),
      momento: { type: 'string', enum: ['ahora', 'despues'] },
    }),
  },
  interno: obj({
    prioridad: { type: 'string', enum: ['alta', 'media', 'baja'] },
    motivo: str('Por qué tiene esa prioridad comercial, en una frase.'),
    guion: str('Primer mensaje de WhatsApp que enviaría el equipo: 2 a 4 frases, con un dato del caso y una pregunta abierta.'),
  }),
})

const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback

/**
 * Validate the model's JSON. Returns null when an essential part is
 * missing, so the caller treats it as a failed generation. List sizes
 * and service ids are enforced here, not trusted.
 */
export function parsePlan(
  raw: unknown,
): { plan: DiagnosticPlan; interno: DiagnosticInternal } | null {
  if (!isRecord(raw)) return null
  const strings = (v: unknown, max: number) =>
    (Array.isArray(v) ? v : []).map(clean).filter(Boolean).slice(0, max)
  const records = (v: unknown) => (Array.isArray(v) ? v : []).filter(isRecord)

  const cuello = isRecord(raw.cuello) ? raw.cuello : {}
  const interno = isRecord(raw.interno) ? raw.interno : {}
  const seen = new Set<string>()

  const plan: DiagnosticPlan = {
    resumen: clean(raw.resumen),
    cuello: { titulo: clean(cuello.titulo), explicacion: clean(cuello.explicacion) },
    causas: strings(raw.causas, 3),
    prioridades: records(raw.prioridades)
      .map((p) => ({
        titulo: clean(p.titulo),
        porque: clean(p.porque),
        como: clean(p.como),
        impacto: oneOf(p.impacto, ['alto', 'medio'] as const, 'medio'),
      }))
      .filter((p) => p.titulo && p.como)
      .slice(0, 3),
    dias30: strings(raw.dias30, 4),
    dias60: strings(raw.dias60, 4),
    dias90: strings(raw.dias90, 4),
    metricas: records(raw.metricas)
      .map((m) => ({
        nombre: clean(m.nombre),
        medicion: clean(m.medicion),
        frecuencia: oneOf(m.frecuencia, ['semanal', 'mensual'] as const, 'mensual'),
      }))
      .filter((m) => m.nombre && m.medicion)
      .slice(0, 4),
    servicios: records(raw.servicios)
      .map((s) => ({
        id: clean(s.id),
        razon: clean(s.razon),
        momento: oneOf(s.momento, ['ahora', 'despues'] as const, 'ahora'),
      }))
      .filter((s) => {
        if (!hasOption(SERVICIOS, s.id) || seen.has(s.id)) return false
        seen.add(s.id)
        return true
      })
      .slice(0, 3),
  }

  if (
    !plan.resumen ||
    !plan.cuello.titulo ||
    !plan.cuello.explicacion ||
    plan.prioridades.length < 2 ||
    plan.dias30.length === 0 ||
    plan.dias60.length === 0 ||
    plan.dias90.length === 0
  ) {
    return null
  }

  return {
    plan,
    interno: {
      prioridad: oneOf(interno.prioridad, ['alta', 'media', 'baja'] as const, 'media'),
      motivo: clean(interno.motivo),
      guion: clean(interno.guion),
    },
  }
}
