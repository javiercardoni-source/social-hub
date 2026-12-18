/**
 * Llaves por marca de las historias automáticas (0040, 18-12-2026).
 *
 * holiday:stories solo arma historias de feriado en las marcas con historias_feriado = true
 * (Calado, una tienda, no saluda en Navidad ni anuncia reservas), e historias:auto no aprueba
 * sola una historia de clima o de feriado si la marca tiene esa llave apagada.
 *
 * Base falsa en memoria (como embajadores.test.ts): imita lo mínimo del query builder de
 * supabase-js que usan estos dos handlers, con los filtros de verdad, así un filtro que falta
 * en la consulta se nota.
 */
import { describe, expect, it, vi } from "vitest"
import { handlers } from "../../worker/src/handlers.ts"
import { agendaHandlers } from "../../worker/src/agenda.ts"
import { arDay } from "../../worker/src/context.ts"
import type { Job, Queue } from "../../worker/src/queue.ts"

type Row = Record<string, unknown>

function fakeDb(tables: Record<string, Row[]>) {
  /** Cada consulta que llegó: tabla y filtros por igualdad (para ver qué marcas se miraron). */
  const consultas: { table: string; eq: Record<string, unknown> }[] = []

  function builder(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    const eqs: Record<string, unknown> = {}
    let updatePayload: Row | null = null
    let limite: number | null = null
    const filas = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
    const api = {
      select: () => api,
      order: () => api,
      update(payload: Row) {
        updatePayload = payload
        return api
      },
      eq(col: string, val: unknown) {
        eqs[col] = val
        filters.push((r) => r[col] === val)
        return api
      },
      neq(col: string, val: unknown) {
        filters.push((r) => r[col] !== val)
        return api
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(r[col]))
        return api
      },
      gt(col: string, val: string) {
        filters.push((r) => String(r[col]) > val)
        return api
      },
      gte(col: string, val: string) {
        filters.push((r) => String(r[col]) >= val)
        return api
      },
      lt(col: string, val: string) {
        filters.push((r) => String(r[col]) < val)
        return api
      },
      lte(col: string, val: string) {
        filters.push((r) => String(r[col]) <= val)
        return api
      },
      like(col: string, patron: string) {
        filters.push((r) => comoLike(String(r[col] ?? ""), patron, "%"))
        return api
      },
      not(col: string, op: string, val: unknown) {
        if (op === "is" && val === null) filters.push((r) => r[col] != null)
        return api
      },
      /** Solo la forma que se usa acá: "col.like.patrón*,col.like.otro*". */
      or(expr: string) {
        const conds = expr.split(",").map((c) => {
          const [col, op, ...resto] = c.split(".")
          return { col, op, val: resto.join(".") }
        })
        filters.push((r) => conds.some(({ col, op, val }) => (op === "like" ? comoLike(String(r[col] ?? ""), val, "*") : r[col] === val)))
        return api
      },
      limit(n: number) {
        limite = n
        return api
      },
      async single() {
        consultas.push({ table, eq: { ...eqs } })
        const rows = filas()
        return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "no encontrado" } }
      },
      then(resolve: (v: { data: unknown; error: null }) => unknown) {
        consultas.push({ table, eq: { ...eqs } })
        const rows = filas()
        if (updatePayload) {
          for (const r of rows) Object.assign(r, updatePayload)
          return resolve({ data: rows.map((r) => ({ id: r.id })), error: null })
        }
        return resolve({ data: limite == null ? rows : rows.slice(0, limite), error: null })
      },
    }
    return api
  }

  return { db: { from: builder }, tables, consultas }
}

function comoLike(valor: string, patron: string, comodin: string): boolean {
  const re = patron
    .split(comodin)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")
  return new RegExp(`^${re}$`).test(valor)
}

const job = (type: string): Job => ({ id: 1, type, payload: {}, attempts: 0, max_attempts: 3, dedupe_key: null })
const queue = { enqueue: vi.fn(async () => {}) } as unknown as Queue

const CALADO = { id: "b-calado", slug: "calado", active: true, rules_json: {}, historias_feriado: false, clima_historias: false }
const FASUTO = { id: "b-fasuto", slug: "fasutofudo", active: true, rules_json: {}, historias_feriado: true, clima_historias: false }
const SENSA = { id: "b-sensa", slug: "sensaciones", active: true, rules_json: {}, historias_feriado: true, clima_historias: true }

describe("holiday:stories · llave historias_feriado", () => {
  it("solo mira las marcas con la llave prendida: Calado no recibe nada", async () => {
    const enDosDias = arDay(new Date(Date.now() + 2 * 86_400_000))
    const { db, consultas } = fakeDb({
      cos_posts: [],
      cos_special_days: [{ day: enDosDias, name: "Feriado de prueba", kind: "feriado", brand_id: null }],
      cos_settings: [{ id: true, ai_model: "x", ai_model_light: "y", publish_mode: "simulated", storage_driver: "supabase", global_pause: false, foto_fija: false }],
      cos_brands: [CALADO, FASUTO, { ...SENSA, active: false }],
      // Sin Instagram: el handler corta ahí. Lo que importa es a qué marcas llegó a mirar.
      cos_social_accounts: [],
    })

    await handlers["holiday:stories"](job("holiday:stories"), { db: db as never, queue, log: () => {} } as never)

    const miradas = consultas.filter((c) => c.table === "cos_social_accounts").map((c) => c.eq.brand_id)
    expect(miradas).toEqual(["b-fasuto"])
  })
})

describe("historias:auto · la llave de la marca manda sobre lo ya armado", () => {
  it("aprueba solo las historias de marcas con su llave prendida", async () => {
    const futuro = new Date(Date.now() + 48 * 3600_000).toISOString()
    const post = (id: string, campaign: string, marca: Row) => ({
      id,
      campaign,
      status: "PENDING_APPROVAL",
      render_qa: { score: 90 },
      scheduled_at: futuro,
      cos_brands: { clima_historias: marca.clima_historias, historias_feriado: marca.historias_feriado },
    })
    const { db, tables } = fakeDb({
      cos_settings: [{ id: true, historias_auto: true, aprobador_auto: "u-javier" }],
      cos_posts: [
        post("feriado-calado", "feriado:2027-02-08:1", CALADO),
        post("feriado-fasuto", "feriado:2027-02-08:1", FASUTO),
        post("clima-fasuto", "clima:2027-02-08:lluvia", FASUTO),
        post("clima-sensa", "clima:2027-02-08:lluvia", SENSA),
      ],
    })

    await agendaHandlers["historias:auto"](job("historias:auto"), { db: db as never, queue, log: () => {} } as never)

    const estado = Object.fromEntries(tables.cos_posts.map((p) => [p.id, p.status]))
    expect(estado).toEqual({
      "feriado-calado": "PENDING_APPROVAL", // llave de feriado apagada
      "feriado-fasuto": "SCHEDULED",
      "clima-fasuto": "PENDING_APPROVAL", // llave de clima apagada
      "clima-sensa": "SCHEDULED",
    })
  })
})
