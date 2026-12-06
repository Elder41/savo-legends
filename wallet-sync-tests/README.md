# Pruebas de SAVO LEGENDS: progreso por wallet (PR #18)

Rama solo de pruebas. **No contiene el juego y no debe publicarse como producción.**

Las pruebas abren `index.html` en Chromium (Playwright) con un Worker y un Klever **simulados**.
No llaman al Worker real, no tocan D1 y no usan ninguna wallet real.

## Cómo ejecutarlas

```bash
pip install playwright
python -m playwright install chromium

# Clonar la rama del PR #18 en otra carpeta
git clone -b fix/wallet-scoped-progress https://github.com/Elder41/savo-legends ../savo-pr18

python wallet-sync-tests/02_sync_and_wallet_switch.py   ../savo-pr18
python wallet-sync-tests/03_guest_link.py               ../savo-pr18
python wallet-sync-tests/04_guest_link_failures_and_lock.py ../savo-pr18
python wallet-sync-tests/05_connect_and_sign_in_flow.py ../savo-pr18
python wallet-sync-tests/06_conflict_and_version_order.py ../savo-pr18
python wallet-sync-tests/08_timeouts_and_pending_requests.py ../savo-pr18
python wallet-sync-tests/09_busy_and_stalled_body.py ../savo-pr18     # necesita openssl
python wallet-sync-tests/09_negative_controls.py ../savo-pr18       # controles negativos de 09

# Respuestas reales de worker.js contra los validadores de index.html (Node 22+)
node wallet-sync-tests/07_worker_answer_conformance.mjs /ruta/a/worker.js ../savo-pr18/index.html
```

El argumento es la **ruta absoluta o relativa** a la carpeta que contiene `index.html`.
Cada script imprime `PASS` o `FAIL` por caso. Las líneas `console: Failed to load resource`
son las consultas de saldo bloqueadas a propósito y no son fallos.

## Qué cubren

| Script | Casos |
|---|---|
| 02 | Invitado no se sube; A y B separadas; datos locales viejos no rebajan el servidor; minería tardía de A no toca B; sin subida al cerrar sesión |
| 03 | Vinculación de invitado: requiere sesión, rechazada si D1 ya tiene progreso, una sola vez |
| 04 | Error 500, respuesta perdida, bloqueo de cambio de wallet y minería durante la vinculación |
| 06 | Versiones inválidas o viejas en minería y acciones, recuperación tras miningStats mal formado, respuestas de minería mal formadas (miningStats, miners, drops), validación estricta de versiones, respuestas tardías de A después de cambiar a B, 409 con y sin cuerpo, 409 durante la vinculación (rollback sin cambios), respuestas viejas o fuera de orden que no retroceden la versión |
| 08 | Peticiones colgadas (subida, acción, minería, vinculación) que vencen por tiempo límite; minería tras cambiar de wallet con una petición colgada; respuesta tardía de A tras cambiar a B |
| 09 | Una acción tardía de A no libera el bloqueo `busy` de B; respuestas reales (servidor HTTPS local) cuyo JSON se queda a medias se cancelan por tiempo límite. `09_negative_controls.py` quita cada protección en una copia y comprueba que 09 falla |
| 07 | Ejecuta worker.js real (D1 simulado) y pasa 140 respuestas de minería (pico 1–4, valores cerca del máximo) y 5 de acciones por los validadores copiados de index.html |
| 05 | Conectar/firmar con Klever simulado, botón, conflicto de perfil, batalla, Connect fallido, cambio de wallet durante la vinculación |

## Límites

- El servidor simulado no reproduce todas las reglas de `worker.js` (por ejemplo, los topes del primer guardado).
- No prueba Klever real ni la extensión de Chrome: eso requiere la prueba manual con dos wallets vacías.
