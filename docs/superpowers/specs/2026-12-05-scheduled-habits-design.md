# Hábitos programados (con fecha de inicio y de fin)

## Por qué
Retos y tratamientos con duración: «30 días sin azúcar», unas pastillas por dos semanas. Hoy todo hábito dura para siempre.

## Lo acordado
- **Editor:** apartado «Duración»: «Siempre» (por defecto, como ahora) o «Entre fechas» con Inicio y Fin (ambas obligatorias; Fin ≥ Inicio). Valores por defecto: hoy y hoy + 29 días.
- **Antes del inicio:** no aparece en Hoy. En el modo Editar de Hoy se ve con «Empieza el 10 dic».
- **Durante:** como cualquier hábito.
- **Después del fin:** desaparece de Hoy; sus recordatorios dejan de llegar. El historial se queda y sigue en Progreso. En Editar: «Terminó el 9 ene».
- **Rachas y porcentajes:** solo cuentan días dentro de las fechas; terminar no rompe la racha.
- **Recordatorios:** solo dentro de las fechas, aunque la app no se abra: el servidor (worker/) recibe las fechas y las respeta. Se republica.
- **Progreso:** en Mes y Año el hábito solo aparece en los meses/años que tocan sus fechas. La hoja de un día solo muestra los hábitos activos ese día.

## No objetivos
- Repetir el reto automáticamente, plantillas de retos, celebración al terminar.

## Enfoques considerados
- **Dos campos opcionales en el hábito (`from`, `to`, 'YYYY-MM-DD') y un único criterio `activeOn(h, key)` (elegido):** un solo lugar decide si un hábito cuenta un día; el resto de la app filtra con él.
- Archivar el hábito al terminar (otra lista): más estado que mantener y migrar; descartado.
- Calcular todo en cada vista sin helper: duplicaría la regla en 6 sitios; descartado.

## Decisiones del constructor
- Validación en `store.js` (fechas válidas, `from ≤ to`; si no, se ignoran: el hábito queda «Siempre»).
- Para hábitos terminados, rachas y periodos se calculan como si «hoy» fuera el día siguiente al fin.
