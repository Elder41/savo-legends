# SAVO Genesis VIP · Fase 1 (rama de pruebas)

Membresía Fundador para quienes tengan alguno de los 24 **SAVO Genesis NFTs** (colección **SAVOFL-2RGS** en la blockchain de Klever). Las imágenes parecen cartas de luchadores, pero cada uno es un NFT único; los luchadores de la pantalla de selección son personajes del juego, no NFT.
Sin reparto de ingresos, sin pagos a los dueños y sin ventajas de combate.

## Qué hace la Fase 1
| Pieza | Dónde | Estado |
|---|---|---|
| Comprobación de propiedad en la blockchain (API de Klever), hecha por el servidor en cada pedido | `worker.js` · `genesisVip()` | listo, APAGADO |
| Descuento por rareza en el **Shop** (paquetes de picos) y en las **armas de Swamp Defense** | `handleShopAction`, `handleSwampWeaponAction` | listo, APAGADO |
| Registro de cada descuento usado (quién, qué NFT, precio normal y pagado) | tabla `genesis_vip_uses` (migración 0008) | migración **sin aplicar** |
| Panel de administración de solo lectura | `GET /api/admin/genesis` + panel dentro de la sección NFTs | listo, solo billeteras admin |

Descuentos por defecto: Común 5 % · Rara 6 % · Épica 8 % · Legendaria 10 %. Con varios Genesis NFTs cuenta el de mayor rareza (nunca se suman).

## Reglas de seguridad
1. **Nada del navegador cuenta**: el servidor pregunta a la blockchain quién tiene cada Genesis NFT en el momento del pedido. Si no puede comprobarlo, el pedido espera (503), sin inventar un precio.
2. **El precio queda fijado en el pedido** y la confirmación exige pagar *exactamente* ese importe, con la referencia del pedido, desde la billetera que lo pidió (comprobación ya existente). Pagar otro importe no entrega nada.
3. **Un NFT, una billetera a la vez**: si un Genesis NFT se usó desde una billetera, otra billetera no puede usarlo durante 24 h (`GENESIS_VIP_LOCK_SECONDS`). Si el NFT se vende, el nuevo dueño recibe el beneficio pasado ese tiempo y el antiguo lo pierde en ese mismo momento.
4. **Carreras**: dos pedidos a la vez con el mismo NFT → solo uno con descuento (la comprobación va dentro de la misma transacción de base de datos).
5. **Tesorería excluida**: los Genesis NFTs sin vender (`GENESIS_TREASURY_WALLETS`) no dan descuento.
6. **Límites**: cada descuento entre 0,01 % y 20 %; valores inválidos vuelven a 5/6/8/10 %.
7. **Pagos duplicados**: cada transacción solo se acepta una vez en todo el juego (registro `used_payments`, ya existente).
8. **Panel**: solo billeteras en `GENESIS_ADMIN_WALLETS`, con sesión firmada; solo lee, no cambia nada ni firma nada.
9. **Claves**: la Fase 1 no usa ninguna clave de firma ni mueve fondos del juego. Todos los pagos los firma el comprador en Klever Wallet.

Riesgo que queda: el servidor confía en la API pública de Klever (`api.mainnet.klever.org`). Si esa API diera datos falsos, el daño máximo es un descuento de como mucho el 20 % en un pedido.

## Cómo activarlo (solo con autorización del propietario)
1. Comprobar la base de datos de producción y aplicar `worker/migrations/0008_genesis_vip.sql` (solo añade una tabla).
2. Modo prueba: `GENESIS_VIP_TEST_WALLETS=<billeteras de prueba>`, `GENESIS_TREASURY_WALLETS=<billetera dueña de los NFT sin vender>`, `GENESIS_ADMIN_WALLETS=<tu billetera>`.
3. Para todos: `GENESIS_VIP_ENABLED=true`.
Sin el paso 1 el descuento se queda apagado aunque se activen las variables.

### Cómo aplicar la migración 0008 (revisión de la base de datos del 2026-12-14)
La base de datos de producción (`savo-legends-db`) no tiene la tabla `d1_migrations`: las migraciones anteriores se aplicaron a mano. Comprobado en solo lectura: la tabla `genesis_vip_uses` no existe, y `shop_orders` tiene las columnas que usa el VIP (`id`, `status`, `tx_hash`), así que no hay que cambiarla.
1. **A mano, nunca con el comando automático.** Se aplica en Cloudflare → D1 → `savo-legends-db` → Console, pegando solo el contenido de `0008_genesis_vip.sql`. Nunca usar `wrangler d1 migrations apply`: al no encontrar `d1_migrations` intentaría aplicar otra vez todas las migraciones desde la 0001.
2. **Antes, apuntar el punto de restauración.** D1 guarda el historial de la base de datos (Time Travel): en la misma consola, su ayuda indica cómo obtener el marcador (bookmark) del momento actual y cómo volver a él con `/restore`. Si algo saliera mal, se restaura ese marcador.
3. **Después, comprobarlo en solo lectura:** `SELECT name FROM sqlite_master WHERE name LIKE '%genesis%';` debe mostrar `genesis_vip_uses` y sus dos índices.

## Pruebas
- Servidor: `node --test worker/tests/genesis-vip.test.mjs` (15 pruebas con blockchain simulada) y la batería completa `node --test worker/tests/*.test.mjs signer/tests/*.test.mjs`.
- Pantalla: `python3 tests/browser/genesis_vip_ui.py .` (rama de la web).

## Pendiente (fases siguientes)
- Insignia de Fundador en chat y rankings, acceso anticipado, preventa, votaciones, muro de Fundadores.
- Actualizar el texto de los 24 Genesis NFTs en la blockchain ("Membresía Fundador, sin ventajas de combate"): lo firma el propietario.
- Venta de los Genesis NFTs (precios en KLV) y consulta legal antes de anunciar beneficios.
