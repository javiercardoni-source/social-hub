-- ============================================================================
-- Content OS — Interruptor por marca para las historias de feriado (18-12-2026)
--
-- Hasta ahora holiday:stories armaba las historias de feriado (y el saludo del 25/12 y el 1/1)
-- para TODA marca activa con Instagram, y se aprueban solas (cos_settings.historias_auto). Las de
-- clima ya tenían su llave por marca (clima_historias); las de feriado no. Calado (tienda de
-- rejillas y deco, cargada el 18-12-2026) no tiene que recibirlas.
--
-- · historias_feriado: apagada por defecto. Se prende en las tres de comida, así siguen como hoy.
--   Calado, y cualquier marca que se sume, queda apagada hasta que se prenda a mano en Marca.
-- · clima_historias: el default pasa a false, así ninguna marca nueva publica sola. Las marcas
--   que ya existen conservan su valor (cambiar el default no toca filas).
-- ============================================================================

alter table public.cos_brands add column if not exists historias_feriado boolean not null default false;

update public.cos_brands
   set historias_feriado = true
 where slug in ('sensaciones', 'bijutsukan', 'fasutofudo');

alter table public.cos_brands alter column clima_historias set default false;
