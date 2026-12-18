import { describe, expect, it } from "vitest"
import { archivoDriveDe, BASE_MAX_BYTES, borradoEnDrive, carpetaDeLink, carpetaDeOrigen, elegirTanda, esIdDrive } from "../../shared/cos/base-fotos"

const f = (id: string, extra: Partial<{ mimeType: string; size: string; createdTime: string; md5Checksum: string }> = {}) => ({
  id,
  name: `${id}.jpg`,
  mimeType: "image/jpeg",
  path: "",
  createdTime: `2025-01-${id.padStart(2, "0")}T00:00:00Z`,
  ...extra,
})

describe("elegirTanda", () => {
  it("trae los más nuevos primero y respeta el límite", () => {
    const t = elegirTanda([f("1"), f("3"), f("2")], new Set(), new Set(), 2)
    expect(t.elegidos.map((x) => x.id)).toEqual(["3", "2"])
    expect(t.quedan).toBe(1)
    expect(t.total).toBe(3)
  })

  it("no repite lo ya traído ni lo que está en camino", () => {
    const t = elegirTanda([f("1"), f("2"), f("3"), f("4")], new Set(["4"]), new Set(["3"]), 10)
    expect(t.elegidos.map((x) => x.id)).toEqual(["2", "1"])
    expect(t.yaTraidos).toBe(1)
    expect(t.quedan).toBe(0)
  })

  it("separa formatos no soportados y videos demasiado pesados", () => {
    const t = elegirTanda(
      [f("1"), f("2", { mimeType: "application/pdf" }), f("3", { mimeType: "video/mp4", size: String(BASE_MAX_BYTES + 1) }), f("4", { mimeType: "image/heic" })],
      new Set(),
      new Set(),
      10,
    )
    expect(t.elegidos.map((x) => x.id)).toEqual(["4", "1"])
    expect(t.noSoportados).toBe(1)
    expect(t.pesados).toBe(1)
  })

  it("la misma foto copiada en dos carpetas entra una sola vez", () => {
    const t = elegirTanda([f("1", { md5Checksum: "aaa" }), f("2", { md5Checksum: "aaa" }), f("3")], new Set(), new Set(), 10)
    expect(t.elegidos.map((x) => x.id)).toEqual(["3", "2"])
  })

  it("una copia no entra aunque la original haya venido en otra tanda", () => {
    const archivos = [f("1", { md5Checksum: "aaa" }), f("2", { md5Checksum: "aaa" }), f("3", { md5Checksum: "bbb" })]
    // La 1 ya se trajo antes: la 2 es su copia.
    const t = elegirTanda(archivos, new Set(["1"]), new Set(), 10, "todo", new Set(["aaa"]))
    expect(t.elegidos.map((x) => x.id)).toEqual(["3"])
    expect(t.repetidos).toBe(1)
    expect(t.quedan).toBe(0)
  })

  it("una copia de algo que está en camino tampoco entra", () => {
    const t = elegirTanda([f("1", { md5Checksum: "aaa" }), f("2", { md5Checksum: "aaa" })], new Set(), new Set(["1"]), 10)
    expect(t.elegidos).toEqual([])
    expect(t.repetidos).toBe(1)
  })

  it("entre dos iguales con la misma fecha, gana el nombre sin 'copia'", () => {
    const mismo = "2025-03-16T00:00:00Z"
    const t = elegirTanda(
      [{ ...f("1", { md5Checksum: "aaa", createdTime: mismo }), name: "15C_6442 - copia.jpg" }, { ...f("2", { md5Checksum: "aaa", createdTime: mismo }), name: "15C_6442.jpg" }],
      new Set(),
      new Set(),
      10,
    )
    expect(t.elegidos.map((x) => x.name)).toEqual(["15C_6442.jpg"])
  })

  it("puede traer solo fotos o solo videos", () => {
    const archivos = [f("1"), f("2", { mimeType: "video/mp4" }), f("3", { mimeType: "video/quicktime" }), f("4", { mimeType: "image/png" })]
    const soloVideos = elegirTanda(archivos, new Set(), new Set(), 10, "videos")
    expect(soloVideos.elegidos.map((x) => x.id)).toEqual(["3", "2"])
    expect([soloVideos.fotos, soloVideos.videos]).toEqual([2, 2])
    expect(soloVideos.quedan).toBe(0)
    expect(elegirTanda(archivos, new Set(), new Set(), 10, "fotos").elegidos.map((x) => x.id)).toEqual(["4", "1"])
  })

  it("límite 0 no trae nada", () => {
    expect(elegirTanda([f("1")], new Set(), new Set(), 0).elegidos).toEqual([])
  })
})

describe("carpetaDeLink", () => {
  it("entiende los formatos de link de Drive", () => {
    expect(carpetaDeLink("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing")).toBe("1AbCdEfGhIjKlMnOp")
    expect(carpetaDeLink("https://drive.google.com/drive/u/1/folders/1AbCdEfGhIjKlMnOp")).toBe("1AbCdEfGhIjKlMnOp")
    expect(carpetaDeLink("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp")).toBe("1AbCdEfGhIjKlMnOp")
    expect(carpetaDeLink("1AbCdEfGhIjKlMnOp")).toBe("1AbCdEfGhIjKlMnOp")
  })
  it("rechaza lo que no es un link de carpeta", () => {
    expect(carpetaDeLink("hola")).toBeNull()
    expect(carpetaDeLink("https://google.com")).toBeNull()
  })
})

describe("esIdDrive", () => {
  it("acepta ids reales de Drive (no son UUID)", () => {
    expect(esIdDrive("1AbCdEfGhIjKlMnOp_qR-sT")).toBe(true)
  })
  it("rechaza vacío, basura o intentos de inyectar en la consulta", () => {
    for (const v of [undefined, "", "corto", "abc' or '1'='1", 42]) expect(esIdDrive(v)).toBe(false)
  })
})

describe("regla de la base (00_BASE + Basurero)", () => {
  it("cada origen va a su subcarpeta; lo desconocido a «otros»", () => {
    expect(carpetaDeOrigen("manual")).toBe("subido en la app")
    expect(carpetaDeOrigen("turnos")).toBe("cocina")
    expect(carpetaDeOrigen("instagram")).toBe("instagram")
    expect(carpetaDeOrigen("raro")).toBe("otros")
  })

  it("el archivo de Drive: el propio si vino de la base, si no la copia archivada", () => {
    expect(archivoDriveDe({ source: "drive", source_external_id: "1AbCdEfGhIjKlMnOp", drive_file_id: null })).toBe("1AbCdEfGhIjKlMnOp")
    expect(archivoDriveDe({ source: "manual", source_external_id: "manual:x", drive_file_id: "1ZzZzZzZzZzZz" })).toBe("1ZzZzZzZzZzZz")
    expect(archivoDriveDe({ source: "instagram", source_external_id: "18123", drive_file_id: null })).toBeNull()
  })

  it("borrado en Drive: no existe, papelera o Basurero; cambiarlo de carpeta no cuenta", () => {
    const basureros = new Set(["BAS"])
    expect(borradoEnDrive(null, basureros)).toBe(true)
    expect(borradoEnDrive({ trashed: true, parents: ["X"] }, basureros)).toBe(true)
    expect(borradoEnDrive({ trashed: false, parents: ["BAS"] }, basureros)).toBe(true)
    expect(borradoEnDrive({ trashed: false, parents: ["OTRA"] }, basureros)).toBe(false)
  })
})
