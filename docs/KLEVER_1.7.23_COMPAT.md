# SAVO · Compatibilidad con Klever Blockchain v1.7.23

Fecha: 2026-12-14 · Rama de pruebas · Producción, contratos, migraciones, pagos y economía **sin tocar**.

## Resumen

**Veredicto: compatible.** Ninguno de los 107 cambios entre Klever v1.7.22 y v1.7.23 rompe nada de SAVO:

- **Genesis NFTs:** se siguen leyendo igual.
- **Genesis VIP:** sigue verificando la propiedad en la blockchain.
- **Pagos en KLV:** se siguen comprobando con las mismas reglas.
- **Firmador de premios de la ruleta:** sigue produciendo transacciones válidas.

Varios cambios de Klever, además, **refuerzan** la seguridad de lo que ya hacemos.

**Qué revisé:** el código fuente oficial de Klever (etiqueta v1.7.23, commit `66ba6d9` del 2026-12-01), comparado con la v1.7.22, y todo el código de SAVO que habla con Klever.

**Limitación:** desde este entorno no puedo conectarme a la API de Klever, así que **no consulté en vivo** los 24 NFT. Al final hay dos enlaces para comprobarlo desde tu teléfono en un minuto.

## 1. SAVO Genesis NFTs (SAVOFL-2RGS)

**Cómo se verifican:** el servidor pregunta a la API de Klever qué NFT de SAVOFL-2RGS tiene una billetera. Solo cuentan:

- la colección exacta;
- los nonces del 1 al 24;
- un saldo mayor que 0.

Nada de lo que envía el navegador cuenta.

**Qué cambia con la v1.7.23:**
- **Más seguridad en las transferencias de NFT.** Una transferencia de varios activos se comprueba entera antes de mover nada. Un registro de NFT que ya no tiene el NFT no se puede mover.
- **Mercado más seguro para vender los Genesis NFTs.** Cada orden de venta tiene ahora un identificador único, así que una venta ya no puede pisar a otra. Los pagos de esas ventas solo pueden hacerse en KLV o en un token fungible. Como vamos a vender en KLV, está bien.
- **Un NFT puesto a la venta queda en depósito del mercado**, fuera de la billetera del vendedor. Para el VIP significa que **quien pone su NFT a la venta pierde el descuento mientras esté en venta**. Es lo correcto; lo confirma una prueba nueva.

**Lo que no cambia:** las rutas de la API que usamos (`/v1.0/address/{billetera}/collection/SAVOFL-2RGS` y `/v1.0/assets/holders/SAVOFL-2RGS`) no se tocaron en esta versión.

## 2. SAVO Genesis VIP

**Verificación de propiedad:** correcta. En cada pedido se pregunta a la blockchain en ese momento. Si Klever no responde, el pedido espera (503) y **nunca inventa un descuento**.

**Descuento por rareza:** confirmado por las pruebas.
- Común 5 %, Rara 6 %, Épica 8 %, Legendaria 10 %.
- Con varios NFT cuenta el de mayor rareza; no se suman.
- El precio queda fijado en el pedido.

**Sin datos falsos del navegador:** el precio y la rareza los decide solo el servidor. El navegador solo muestra lo que el servidor le dice.

**Pruebas nuevas:**
- Nonce y saldo escritos como texto en vez de número: se leen igual y dan la rareza real.
- NFT puesto a la venta: el vendedor paga el precio normal mientras el NFT está en el mercado.

## 3. Pagos en KLV (tienda, armas del pantano, mercado de KLV)

**Construcción de transacciones:**
- El juego construye los pagos con el SDK web de Klever y el nodo: transferencias simples de KLV con la referencia «SAVO:<pedido>».
- La v1.7.23 cambió cómo el nodo empaqueta los contratos que tienen listas internas (mapas). Las transferencias de KLV **no tienen mapas**, así que sus bytes y su hash no cambian.
- Las transacciones ya firmadas tampoco se ven afectadas.

**Comprobación de pagos en el servidor (sin cambios):** el pago se acepta solo si cumple todo esto:
- la transacción tiene `status = success` y `resultCode = Ok`;
- la envía la misma billetera que hizo el pedido;
- es posterior al pedido;
- tiene **un solo** contrato de transferencia de KLV;
- el receptor y el importe son exactos;
- lleva la referencia del pedido;
- su hash no se ha usado nunca antes (tabla `used_payments`).

**Nuevas respuestas de Klever, ya cubiertas:**
- **Transferencia rechazada:** la v1.7.23 añade un «recibo de error» que indica el campo que falló. Seguimos rechazando la transacción por su estado y no se entrega nada.
- **Respuestas «400» con el formato común nuevo, y «429 sistema ocupado»:** el pedido queda pendiente y se entrega una sola vez cuando Klever responde.
- **Transacciones con varios activos a la vez (KLV + NFT):** no se aceptan como pago de la tienda.

**Firmador de premios (ruleta):**
- Construye y firma las transacciones él mismo, con el mismo formato que Klever.
- La v1.7.23 **no cambió el formato de las transacciones**; el único cambio en los formatos internos de Klever es un campo de votaciones.
- Las transferencias no usan mapas.
- El nodo ahora verifica siempre la firma; las nuestras son válidas.
- Si el nodo está ocupado, el firmador reintenta con **los mismos bytes firmados**, así que nunca paga dos veces.

## 4. Ecosistema

**Fighting Legends:** solo lee qué Genesis NFTs tiene la billetera, sin firmar nada, para la insignia y el aura. Compatible.

**Swamp Defense:** las armas se pagan por el mismo camino que la tienda y con la misma comprobación. Compatible.

**SAVO Miners:** no envía transacciones. Muestra saldos leídos de la API. Compatible.

**Mejoras de seguridad recomendadas** (todavía no aplicadas: necesitan tu aprobación):
1. **Fijar la versión del SDK de Klever.** Ahora se carga `kleverchain-sdk-web-esm-1-0-x.js`, que se actualiza solo. Fijar una versión exacta y alojar una copia revisada evita que un cambio externo altere el código que firma los pagos.
2. **Esperar unos bloques antes de entregar.** Hoy se entrega en cuanto la API dice «success». Klever v1.7.23 corrigió cómo se borran los datos de un bloque revertido, lo que confirma que las reversiones pueden ocurrir aunque sean raras. Esperar 2–3 bloques (unos 10 s) antes de entregar compras grandes añade margen.
3. **Una caída de Klever con el VIP activo.** Si la API de Klever no responde, nadie puede hacer pedidos en la tienda. Hoy ya pasa algo parecido, porque confirmar un pago también necesita la API. Se podría vender al precio normal cuando no se pueda leer la blockchain. Es una decisión de negocio tuya.
4. **El panel de administración y los NFT en venta.** Si un Genesis NFT está a la venta, el panel podría mostrar la dirección del depósito del mercado como dueña y contarlo como «vendido». Lo comprobaremos con la primera venta real y se puede marcar como «En venta».

**Rendimiento:** la v1.7.23 incluye mejoras internas del nodo (límites de la API, caché de transacciones). No requieren cambios nuestros. Los mensajes de «Klever está ocupado» ya se tratan como «pendiente».

## 5. Precompilación de contratos

**Qué es:** la v1.7.23 hace que los nodos de Klever **compilen por adelantado** los contratos inteligentes (KVM/WASM) en cuanto ven una llamada en la cola de transacciones. La primera llamada a un contrato grande pasa de unos 107 ms a 1 ms, y ya no corre el riesgo de quedarse sin tiempo de ejecución.

**Para SAVO hoy:** **no nos afecta**, porque SAVO no usa contratos inteligentes. Usamos transferencias nativas de KLV y NFT, y la lógica está en nuestro servidor.

**Para el futuro:** si algún día movemos algo a un contrato en la blockchain (un torneo con premio en depósito o el VIP verificable en la cadena), esas llamadas serán más rápidas y fiables sin hacer nada. Lo activa cada nodo de Klever; nosotros no tenemos que configurarlo. Antes de crear un contrato habría que pasar una auditoría de seguridad.

## 6. Pruebas

**Hechas** (rama de pruebas, servidor):
- 204 de 204 pruebas, 3 veces.
- Las 7 nuevas de compatibilidad con v1.7.23: 5 de pagos y 2 de Genesis NFTs.

**Pendientes, antes de activar el VIP:**
1. **Comprobar en vivo los 24 NFT y sus dueños**, abriendo en tu teléfono:
   - Dueños: https://api.mainnet.klever.org/v1.0/assets/holders/SAVOFL-2RGS?page=1&limit=50
   - Datos de la colección (incluye royalties): https://api.mainnet.klever.org/v1.0/assets/SAVOFL-2RGS
2. **Una compra pequeña real en la tienda** con una billetera que tenga un Genesis NFT, con el VIP en modo prueba.
3. **Una transferencia de prueba** de un Genesis NFT a otra billetera tuya: el beneficio se mueve con el NFT y la billetera anterior lo pierde.
4. **Una venta de prueba** en el mercado, para comprobar el depósito, la pérdida del descuento mientras está en venta y lo que muestra el panel de administración.
5. **Las pruebas de seguridad** que pediste antes de activar pagos reales.
