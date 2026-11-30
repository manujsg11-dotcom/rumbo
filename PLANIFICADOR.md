# Planificador de estudio 2.0

Rumbo calcula un único plan para todos los exámenes y entregas. En **Plan** se ven por separado el estudio programado, el tiempo libre del día y los minutos que quedan por cubrir antes de los plazos. Si algún plazo no cabe, el aviso indica cuánto falta y propone buscar tiempo antes de esa fecha, priorizar contenidos o pedir más plazo para una entrega.

## Cómo calcula el plan

1. La estimación inicial de un examen usa el número de temas, las horas habituales por tema y la dificultad. Los temas marcados como dominados reducen parte de la carga. La distancia al objetivo académico puede aumentarla. Si has indicado las horas a mano, Rumbo usa esa cifra.
2. La estimación automática aprende de hasta seis exámenes o entregas comparables de la misma asignatura en el último año. Da más peso a los registros recientes y conserva parte de la estimación inicial. Una nota baja con poco estudio nunca hace que la estimación baje. Los minutos ya registrados se descuentan de la carga pendiente. Cualquier estudio de hoy también consume tiempo libre de hoy.
3. El plan compara la carga acumulada en cada plazo con los minutos disponibles hasta ese día. La preparación de un examen termina la víspera. Una tarea se puede hacer el día de entrega, y una tarea atrasada sigue pendiente y entra en el plan de hoy. Si falta tiempo, el plan protege los plazos cercanos y reparte capacidad entre los que coinciden según su carga, dificultad y situación académica.
4. Con las cargas asignadas, Rumbo reserva en cada día lo que ya no cabría después y distribuye el resto dentro de una ventana preferida. Puede empezar antes si es necesario. Recalcula el plan cuando cambian el horario, los plazos o el progreso. Los bloques hechos mantienen su identificador y los minutos registrados cuentan una vez.
5. La preparación intercala recuperación de memoria, ejercicios, corrección y simulacros. Los repasos de mantenimiento se ofrecen, si hay tiempo, al cabo de uno, tres y siete días desde el último estudio de la materia. El repaso breve del día del examen también usa el tiempo sobrante.

El déficit es el mayor exceso de demanda acumulada sobre la capacidad disponible hasta cualquiera de los plazos. Así se detecta una falta de tiempo temprano aunque, sumando todos los días, sobren horas. El límite manda también si quedan pocos minutos o se marca un día de descanso.

La capacidad acumulada se calcula con semanas completas y excepciones fechadas. Los bloques se generan cuando una vista los necesita. Al consultar un plazo lejano, el plan puede saltar periodos sin disponibilidad o en los que todavía no necesita asignar bloques.

## Pruebas

Desde el repositorio web, ejecuta `node --test tests/planificador.test.cjs`. La batería comprueba plazos simultáneos, tiempo insuficiente, días de descanso, sesiones manuales y cronometradas, sincronización de historial y 240 calendarios generados para verificar el límite diario y el déficit mínimo.

Para probar la interfaz, ejecuta `npm install` y `npx playwright-core install chromium`, después `npm run test:ui`. Si ya tienes Edge, puedes usarlo con `$env:RUMBO_BROWSER_CHANNEL='msedge'` en PowerShell y omitir la descarga de Chromium. Las pruebas levantan un servidor local y cubren escritorio, pantalla móvil, funcionamiento sin conexión en la subruta de Pages y el fragmento de Claude con un servicio de almacenamiento simulado. Para ejecutar ambas baterías, usa `npm test`.

Para abrir Rumbo en local, ejecuta `node scripts/preview.cjs` y visita [Rumbo local](http://127.0.0.1:8765/rumbo/).

## Actualizar el Artifact existente

En el espacio de trabajo Rumbo, `app/index.html` contiene el fragmento HTML completo que acepta Claude. En una copia del repositorio web, obtén el mismo fragmento con `node scripts/export-artifact.cjs rumbo-artifact.html`.

Actualiza el código del Artifact actual en el mismo enlace y conserva sus capacidades `db`, `user` y `assets`. La versión mantiene la clave local `rumbo.v2`, la ruta privada `data/users/<id>/state` y el código de sincronización existente. El cambio de versión no requiere exportar, importar ni transformar los datos.
