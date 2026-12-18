/**
 * Regla de la base en Drive (Javier, 10-10-2026): todo el material vive en
 * Content OS/00_BASE/<marca>, así se limpia directo desde Drive, y lo descartado va a
 * Content OS/Basurero/<marca> — NO a la papelera: nada se borra, se recupera moviéndolo.
 *
 *   drive:ubicar  pone el archivo de un material donde corresponde según su estado:
 *                 descartado → Basurero; si no → de vuelta a la carpeta de donde salió.
 *                 Lo piden las acciones de descartar/recuperar. Mira el estado al correr
 *                 (no el del pedido): si se descarta y recupera rápido, termina bien igual.
 *   drive:sync    cada hora (main.ts): muda a la base lo que quedó en 10_ORIGINALS (antes de
 *                 la regla) y pide a cada marca una tanda chica de su base al Archivo
 *                 (archive:scan-drive con auto: true, que además descarta lo borrado en Drive).
 */
import type { Handler } from "./handlers.ts"
import { BASURERO, driveFromEnv, type DriveFile } from "./drive.ts"
import { PermanentError } from "./queue.ts"
import { archivoDriveDe, carpetaDeOrigen } from "../../shared/cos/base-fotos.ts"

/** Cuántos archivos por marca, por hora, pasan solos de la base al Archivo (0 = apagado). */
const AUTO_POR_HORA = Math.max(0, Number(process.env.BASE_AUTO_POR_HORA ?? 5))

/** Mensaje claro cuando Drive no deja mover (permiso de lector, o conexión vieja sin permiso completo). */
function sinPermiso(f: DriveFile, e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e)
  if (!/\b403\b|insufficient|permission/i.test(msg)) return e instanceof Error ? e : new Error(msg)
  return new PermanentError(
    `Drive no me deja mover «${f.name}»: la carpeta es de otra cuenta y está compartida como lector, ` +
      `o la conexión no tiene permiso completo (correr scripts/drive-conectar.py). ${msg.slice(0, 160)}`,
  )
}

const ubicar: Handler = async (job, { db, log }) => {
  const drive = driveFromEnv()
  if (!drive) return log("drive:ubicar: Drive no está conectado (se saltea)")
  const assetId = String(job.payload.asset_id ?? "")
  const { data: a } = await db
    .from("cos_assets")
    .select("id, source, source_external_id, drive_file_id, review_status, cos_brands(slug)")
    .eq("id", assetId)
    .maybeSingle()
  if (!a) return
  // Si todavía no se archivó, asset:archive lo deja directo donde va (mira el estado).
  const fileId = archivoDriveDe(a)
  if (!fileId) return
  const slug = (a.cos_brands as unknown as { slug: string } | null)?.slug ?? "sin-marca"

  let f: DriveFile
  try {
    f = await drive.meta(fileId)
  } catch (e) {
    if (e instanceof PermanentError) return log("drive:ubicar: el archivo ya no está en Drive", { asset: a.id, file: fileId })
    throw e
  }
  if (f.trashed) return // Javier lo mandó a la papelera: no se rescata

  const basurero = await drive.path([BASURERO, slug])
  const padres = f.parents ?? []
  const enBasurero = padres.includes(basurero)
  try {
    if (a.review_status === "discarded") {
      if (enBasurero) return
      // Se anota de dónde salió (appProperties: hasta 124 bytes, alcanza para un id de carpeta).
      await drive.move(fileId, basurero, padres, { cos_antes: padres[0] ?? null })
      log("drive: al Basurero", { asset: a.id, file: fileId })
    } else {
      if (!enBasurero) return
      const antes = f.appProperties?.cos_antes
      const destino = antes || (await drive.path(["00_BASE", slug, carpetaDeOrigen(a.source)]))
      await drive.move(fileId, destino, [basurero], { cos_antes: null })
      log("drive: recuperado del Basurero", { asset: a.id, file: fileId })
    }
  } catch (e) {
    // Si la carpeta de origen ya no existe, vuelve a la base propia de la marca.
    if (a.review_status !== "discarded" && e instanceof PermanentError && /\b404\b/.test(e.message)) {
      await drive.move(fileId, await drive.path(["00_BASE", slug, carpetaDeOrigen(a.source)]), [basurero], { cos_antes: null })
      return
    }
    throw sinPermiso(f, e)
  }
}

const sync: Handler = async (_job, { db, queue, log }) => {
  const drive = driveFromEnv()
  if (!drive) return

  // 1) Lo archivado antes de la regla (10_ORIGINALS) se muda a la base (o al Basurero).
  const viejos = (await drive.listTree(await drive.path(["10_ORIGINALS"]))).filter((f) => f.appProperties?.cos_asset_id)
  if (viejos.length) {
    const { data: assets } = await db
      .from("cos_assets")
      .select("id, source, review_status, cos_brands(slug)")
      .in("id", viejos.map((f) => f.appProperties!.cos_asset_id))
    const porId = new Map((assets ?? []).map((a) => [a.id as string, a]))
    let movidos = 0
    for (const f of viejos) {
      const a = porId.get(f.appProperties!.cos_asset_id)
      if (!a) continue // material borrado de la app: el archivo queda donde está
      const slug = (a.cos_brands as unknown as { slug: string } | null)?.slug ?? "sin-marca"
      const destino = a.review_status === "discarded" ? [BASURERO, slug] : ["00_BASE", slug, carpetaDeOrigen(a.source as string)]
      await drive.move(f.id, await drive.path(destino), f.parents ?? [])
      movidos++
    }
    log("drive: mudado de 10_ORIGINALS a la base", { movidos })
  }

  // 2) Una tanda chica por marca, de la base al Archivo (la IA analiza de a poco).
  if (!AUTO_POR_HORA) return
  const { data: marcas } = await db.from("cos_brands").select("id").eq("active", true)
  for (const m of marcas ?? []) {
    await queue.enqueue("archive:scan-drive", { brand_id: m.id, limite: AUTO_POR_HORA, auto: true }, { dedupeKey: `scan-drive:${m.id}` })
  }
}

export const driveBaseHandlers: Record<string, Handler> = {
  "drive:ubicar": ubicar,
  "drive:sync": sync,
}
