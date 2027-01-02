// Carga piezas ya terminadas (imagen sola, carrusel, reel o historia, con su texto y su fecha) como
// publicaciones PENDIENTES DE APROBACIÓN, para Instagram y Facebook de una marca. Nada sale sin que
// alguien apruebe.
//
//   node --env-file=.env.local scripts/importar-piezas.mjs <manifiesto.json> [--dry-run]
//
// Manifiesto: { "brand": "brotherstudio", "pieces": [ { "campaign": "redes:s1:lunes",
//   "post_type": "carousel" | "feed" | "reel" | "story", "caption": "...",
//   "scheduled_at": "2027-01-04T14:00:00Z", "files": ["/ruta/1.jpg", ...],
//   "platforms": ["instagram"] (opcional: por defecto, todas las cuentas conectadas) } ] }
//
// · feed = 1 imagen · carousel = 2 a 10 imágenes · reel = 1 video mp4 ya editado (hasta 48 MB) ·
//   story = 1 imagen o 1 video, sólo Instagram (las historias de Facebook no están soportadas).
// · El video entra sin plantilla, sin música y sin guion: el worker lo publica tal cual
//   (render.ts: «un video sin plantilla ni música se publica tal cual»).
// · Las imágenes entran como material del sistema (source 'sistema'): la IA no las analiza, no les
//   escribe otro texto y no arma borradores propios. Es el mismo camino de las placas de feriado.
// · Idempotente: una imagen ya subida (pieza + posición) y un post ya creado (campaign) se saltean.
// · campaign no empieza con clima: ni feriado:, así que el aprobador automático no las toca.
import { readFileSync, statSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { extname } from "node:path"
import { createClient } from "@supabase/supabase-js"

const [manifestPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"))
const DRY = process.argv.includes("--dry-run")
if (!manifestPath) {
  console.error("Uso: node --env-file=.env.local scripts/importar-piezas.mjs <manifiesto.json> [--dry-run]")
  process.exit(1)
}
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4" }
const esVideo = (f) => extname(f).toLowerCase() === ".mp4"
const MAX_VIDEO = 48 * 1024 * 1024 // el mismo tope que usa el resto de Content OS
const TIPOS = ["carousel", "feed", "reel", "story"]
// A qué cuentas va cada pieza: las que pida el manifiesto; la historia, nunca a Facebook.
const cuentasDe = (p, cuentas) => cuentas.filter((c) => (!p.platforms || p.platforms.includes(c.platform)) && !(p.post_type === "story" && c.platform === "facebook"))
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const fail = (msg) => {
  throw new Error(msg)
}

const { data: brand } = await db.from("cos_brands").select("id, slug, name").eq("slug", manifest.brand).eq("active", true).single()
if (!brand) fail(`marca desconocida: ${manifest.brand}`)
const { data: cuentas } = await db.from("cos_social_accounts").select("id, platform").eq("brand_id", brand.id).in("platform", ["instagram", "facebook"]).eq("status", "connected")
if (!cuentas?.length) fail("la marca no tiene cuentas conectadas")

// Validación antes de tocar nada.
for (const p of manifest.pieces) {
  if (!/^[a-z0-9:-]+$/.test(p.campaign) || /^(clima|feriado):/.test(p.campaign)) fail(`campaign inválida: ${p.campaign}`)
  if (!TIPOS.includes(p.post_type)) fail(`${p.campaign}: post_type inválido`)
  if (p.post_type === "carousel" ? p.files.length < 2 || p.files.length > 10 : p.files.length !== 1) fail(`${p.campaign}: cantidad de archivos inválida`)
  if (p.post_type === "reel" && !esVideo(p.files[0])) fail(`${p.campaign}: el reel tiene que ser un .mp4`)
  if (["carousel", "feed"].includes(p.post_type) && p.files.some(esVideo)) fail(`${p.campaign}: ${p.post_type} sólo lleva imágenes`)
  if (p.platforms && (!Array.isArray(p.platforms) || p.platforms.some((x) => !["instagram", "facebook"].includes(x)))) fail(`${p.campaign}: platforms inválido`)
  if (!cuentasDe(p, cuentas).length) fail(`${p.campaign}: no queda ninguna cuenta conectada para publicarla`)
  if (!p.caption?.trim() || p.caption.length > 2200) fail(`${p.campaign}: texto vacío o muy largo`)
  if (!(new Date(p.scheduled_at).getTime() > Date.now())) fail(`${p.campaign}: la fecha tiene que ser futura`)
  for (const f of p.files) {
    if (!MIME[extname(f).toLowerCase()] || !statSync(f).isFile()) fail(`${p.campaign}: archivo inválido ${f}`)
    if (esVideo(f) && statSync(f).size > MAX_VIDEO) fail(`${p.campaign}: el video pesa más de 48 MB`)
  }
}
console.log(`${brand.name}: ${manifest.pieces.length} piezas → ${cuentas.map((c) => c.platform).join(" + ")}${DRY ? " (simulación: no se escribe nada)" : ""}`)
if (DRY) process.exit(0)

// 1) Archivos → assets del sistema, y a la cola para que el worker les arme la versión.
const assetDe = new Map() // "campaign|posición" → asset id
for (const p of manifest.pieces) {
  for (const [i, file] of p.files.entries()) {
    const externalId = `pieza:${p.campaign}:${i}`
    const { data: ya } = await db.from("cos_assets").select("id").eq("source", "sistema").eq("source_external_id", externalId).maybeSingle()
    if (ya) {
      assetDe.set(`${p.campaign}|${i}`, ya.id)
      continue
    }
    const ext = extname(file).toLowerCase()
    const key = `originals/${brand.slug}/sistema/${randomUUID()}${ext}`
    const up = await db.storage.from("cos-media").upload(key, readFileSync(file), { contentType: MIME[ext] })
    if (up.error) fail(`${externalId}: no se pudo subir (${up.error.message})`)
    const { data: asset, error } = await db
      .from("cos_assets")
      .insert({
        brand_id: brand.id,
        source: "sistema",
        source_external_id: externalId,
        description: `Pieza de redes ya terminada (${p.campaign}), ${esVideo(file) ? "video" : "imagen"} ${i + 1} de ${p.files.length}`,
        submitted_by_label: brand.name,
        mime: MIME[ext],
        size_bytes: statSync(file).size,
        storage_driver: "supabase",
        storage_key: key,
        status: "NEW",
        consent: "ok", // pieza terminada que la marca ya decidió publicar (placa de diseño o video propio)
      })
      .select("id")
      .single()
    if (error) fail(`${externalId}: ${error.message}`)
    assetDe.set(`${p.campaign}|${i}`, asset.id)
    const j = await db.rpc("cos_enqueue_job", { p_type: "asset:process", p_payload: { asset_id: asset.id }, p_dedupe_key: `process:${asset.id}` })
    if (j.error) fail(`cola ${externalId}: ${j.error.message}`)
  }
}

// 2) Esperar a que el worker las deje listas (versión 1 creada).
const ids = [...assetDe.values()]
const versionDe = new Map()
for (let vuelta = 0; vuelta < 120 && versionDe.size < ids.length; vuelta++) {
  const { data } = await db.from("cos_assets").select("id, status, current_version_id").in("id", ids)
  for (const a of data ?? []) {
    if (a.status === "FAILED_PROCESSING") fail(`el worker no pudo procesar el archivo ${a.id}`)
    if (a.current_version_id && ["READY", "IN_USE"].includes(a.status)) versionDe.set(a.id, a.current_version_id)
  }
  if (versionDe.size < ids.length) {
    process.stdout.write(`\r  procesando archivos: ${versionDe.size}/${ids.length}`)
    await new Promise((r) => setTimeout(r, 5000))
  }
}
if (versionDe.size < ids.length) fail(`\nquedaron ${ids.length - versionDe.size} archivos sin procesar: revisá el worker y volvé a correr (no duplica)`)
console.log(`\r  archivos listos: ${ids.length}            `)

// 3) Un post por pieza y por red, en espera de aprobación.
const diaBA = (iso, hora) => new Date(`${new Date(new Date(iso).getTime() - 3 * 3600_000).toISOString().slice(0, 10)}T${hora}:00-03:00`).toISOString()
let creados = 0
let salteados = 0
for (const p of manifest.pieces) {
  for (const c of cuentasDe(p, cuentas)) {
    const campaign = `${p.campaign}:${c.platform}`
    const { data: ya } = await db.from("cos_posts").select("id").eq("brand_id", brand.id).eq("campaign", campaign).maybeSingle()
    if (ya) {
      salteados++
      continue
    }
    const { data: post, error } = await db
      .from("cos_posts")
      .insert({
        brand_id: brand.id,
        account_id: c.id,
        platform: c.platform,
        post_type: p.post_type,
        caption: p.caption.trim(),
        hashtags: "",
        overlay_text: "",
        template: "none", // la pieza ya viene diseñada: no se le dibuja nada encima
        campaign,
        scheduled_at: new Date(p.scheduled_at).toISOString(),
        window_start: diaBA(p.scheduled_at, "09:00"),
        window_end: diaBA(p.scheduled_at, "22:00"),
        schedule_source: "fijo",
        schedule_reason: "Calendario de contenido cargado a mano",
        status: "DRAFT",
      })
      .select("id")
      .single()
    if (error) fail(`${campaign}: ${error.message}`)
    const media = p.files.map((_, i) => ({ post_id: post.id, version_id: versionDe.get(assetDe.get(`${p.campaign}|${i}`)), position: i }))
    const m = await db.from("cos_post_media").insert(media)
    if (m.error) fail(`${campaign}: archivos del post: ${m.error.message}`)
    const t = await db.from("cos_posts").update({ status: "PENDING_APPROVAL" }).eq("id", post.id)
    if (t.error) fail(`${campaign}: ${t.error.message}`)
    const j = await db.rpc("cos_enqueue_job", { p_type: "post:render", p_payload: { post_id: post.id }, p_dedupe_key: `render:${post.id}` })
    if (j.error) fail(`${campaign}: cola de armado: ${j.error.message}`)
    creados++
  }
}
console.log(`✓ ${creados} publicaciones creadas en espera de aprobación, ${salteados} ya estaban.`)
