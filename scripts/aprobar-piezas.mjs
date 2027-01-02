// Aprueba y programa, a la hora EXACTA del manifiesto, las piezas que entró `importar-piezas.mjs`.
//
// Para qué: aprobar desde la pantalla aplica las reglas de separación de la agenda (4 h entre Reels,
// 90 min y tope diario en historias) y corre los horarios. Cuando el dueño de la marca ya aprobó el
// plan completo con sus horas (un mockup, un calendario), este script lo deja tal cual: fija la hora,
// la traba (`schedule_lock`) y hace el mismo camino que la pantalla: PENDING_APPROVAL → APPROVED
// (la base sella el hash) → SCHEDULED.
//
// Sólo toca posts del manifiesto que sigan en PENDING_APPROVAL; lo demás lo saltea (se puede re-correr).
//
//   node --env-file=.env.local scripts/aprobar-piezas.mjs <manifiesto.json> --por <user_id> [--dry-run]
//
// `--por` es el usuario de `cos_members` (approver o admin) que dio el OK: queda como `approved_by`.
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"

const args = process.argv.slice(2)
const manifestPath = args.find((a) => !a.startsWith("--") && a.endsWith(".json"))
const por = args[args.indexOf("--por") + 1]
const DRY = args.includes("--dry-run")
const fail = (msg) => {
  throw new Error(msg)
}
if (!manifestPath || !args.includes("--por") || !por) fail("uso: aprobar-piezas.mjs <manifiesto.json> --por <user_id> [--dry-run]")

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })

const { data: brand } = await db.from("cos_brands").select("id, name").eq("slug", manifest.brand).eq("active", true).single()
if (!brand) fail(`marca desconocida: ${manifest.brand}`)
const { data: member } = await db.from("cos_members").select("user_id, role").eq("user_id", por).maybeSingle()
if (!member || !["admin", "approver"].includes(member.role)) fail("--por tiene que ser un aprobador o admin de Content OS")

let aprobados = 0
let salteados = 0
for (const p of manifest.pieces) {
  const hora = new Date(p.scheduled_at)
  const { data: posts } = await db.from("cos_posts").select("id, campaign, status, first_render_at").eq("brand_id", brand.id).like("campaign", `${p.campaign}:%`)
  if (!posts?.length) {
    console.log(`  falta   ${p.campaign}: todavía no está importada`)
    salteados++
    continue
  }
  for (const post of posts) {
    if (post.status !== "PENDING_APPROVAL") {
      console.log(`  queda   ${post.campaign}: ya está en ${post.status}`)
      salteados++
      continue
    }
    if (!post.first_render_at) fail(`${post.campaign}: la pieza todavía no está lista (sin versión final)`)
    if (!(hora.getTime() > Date.now() + 60_000)) fail(`${post.campaign}: la hora ya pasó (${p.scheduled_at})`)
    if (DRY) {
      console.log(`  iría    ${post.campaign} → ${hora.toISOString()}`)
      continue
    }
    // 1) La hora exacta, trabada: la agenda no la mueve y el guardián no le exige ventana.
    const fijar = await db
      .from("cos_posts")
      .update({
        scheduled_at: hora.toISOString(),
        schedule_lock: true,
        schedule_source: "manual",
        schedule_reason: "Horario aprobado por el dueño de la marca en el plan completo (aprobar-piezas)",
      })
      .eq("id", post.id)
      .eq("status", "PENDING_APPROVAL")
    if (fijar.error) fail(`${post.campaign}: no se pudo fijar la hora (${fijar.error.message})`)
    // 2) Igual que la pantalla: aprobar (la base sella el hash) y programar.
    const ap = await db.from("cos_posts").update({ status: "APPROVED", approved_by: por, approved_at: new Date().toISOString() }).eq("id", post.id).eq("status", "PENDING_APPROVAL").select("id")
    if (ap.error || !ap.data?.length) fail(`${post.campaign}: no se pudo aprobar (${ap.error?.message ?? "cambió de estado"})`)
    const sc = await db.from("cos_posts").update({ status: "SCHEDULED" }).eq("id", post.id)
    if (sc.error) fail(`${post.campaign}: quedó aprobada pero no programada (${sc.error.message})`)
    console.log(`  ✓       ${post.campaign} → ${hora.toISOString()}`)
    aprobados++
  }
}
console.log(`${brand.name}: ${aprobados} programadas, ${salteados} salteadas${DRY ? " (simulación: no se escribe nada)" : ""}`)
