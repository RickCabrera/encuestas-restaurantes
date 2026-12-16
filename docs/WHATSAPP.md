# Verificación por WhatsApp del programa de puntos

Para que nadie gane ni gaste puntos con el celular de otra persona (por ejemplo, un mesero que vio el número del cliente):

- **Ganar**: al final de la encuesta el comensal escribe su celular, le llega un **código de 6 números por WhatsApp** y lo escribe. Solo así se suman los puntos. Si no lo confirma, la encuesta se guarda sin puntos. Si ya ganó hoy en esa sucursal, no se manda mensaje.
- **Celular de confianza (sesión larga)**: cuando el comensal confirma el código desde **su propio celular** (encuesta por QR), ese navegador queda recordado para ese número por **90 días**. Las siguientes veces ya no se le manda WhatsApp para ganar puntos, en ninguna sucursal de la cadena. Cada vez que vuelve, los 90 días empiezan de nuevo. Se guarda una cookie segura (`cuentanos_celular`, HttpOnly, solo para `/api/loyalty`) y en la base solo el hash del token (tabla `loyalty_trusted_devices`). Si el comensal borra los datos del navegador o cambia de celular, se le pide código otra vez. **En la tablet del restaurante nunca se recuerda** (la usan muchas personas): ahí se sigue pidiendo código.
- **Canjear**: en **Panel → Puntos**, el personal elige el premio y toca **Enviar código por WhatsApp**. El código le llega al cliente, él se lo dicta, y solo con ese código se descuentan los puntos. El código sirve solo para ese premio, esa sucursal y ese celular.

Reglas: el código vence en 10 minutos, se permiten 5 intentos, máximo 3 códigos por celular cada 10 minutos y 10 al día. Los ajustes manuales del administrador no piden código.

Sin WhatsApp configurado todo funciona como antes (sin código). La página **Puntos → Premios y configuración** muestra si la verificación está activa.

## Costo

Meta cobra cada mensaje **entregado**. Tarifa de México para mensajes de autenticación desde el 1 de octubre de 2026: **$0.0085 USD (≈ $0.16 MXN)**. Una encuesta con puntos = 1 mensaje (por QR, solo la primera vez en cada celular; en la tablet, cada vez); un canje = 1 mensaje; cada reenvío = 1 mensaje.

## Configuración en Meta (separada de otros productos del portafolio)

El portafolio de Meta Business se comparte con otro producto (Toyaquí). **No se toca nada de ese producto**: Cuéntanos tiene su propia app de Meta, su propia cuenta de WhatsApp Business (WABA), su propio número, token y webhook.

1. **App de Meta nueva** (developers.facebook.com → Mis apps → Crear app → tipo _Empresa_, caso de uso _WhatsApp_), en el portafolio existente.
2. **WABA nueva** dentro del mismo portafolio, con el número de Cuéntanos (sin WhatsApp instalado, que reciba SMS o llamada para el registro). Nombre visible: _Cuéntanos_.
3. **Método de pago** asignado a la WABA nueva (sin eso no salen los mensajes).
4. **Plantilla** `codigo_verificacion`, categoría **Autenticación**, idioma **Español (MEX)** (`es_MX`), con botón **Copiar código**, recomendación de seguridad y vencimiento de 10 minutos.
5. **Usuario del sistema** nuevo (Configuración del negocio → Usuarios del sistema) con acceso **solo** a la app y la WABA de Cuéntanos; token permanente con permisos `whatsapp_business_messaging` y `whatsapp_business_management`.
6. **Webhook** de la app: URL `https://cuentanos.com.mx/api/whatsapp/webhook`, token de verificación = `WHATSAPP_VERIFY_TOKEN`, suscrito al campo `messages`.

## Confirmación al revés (recomendada: sin plantillas ni método de pago)

En lugar de mandarle un código al comensal, **él le escribe a Cuéntanos**: al final de la encuesta toca **Confirmar con WhatsApp** (en la tablet, escanea un QR) y se abre WhatsApp con un mensaje ya escrito, por ejemplo _"Hola Cuéntanos, mi código es K7P2QX"_. El webhook recibe el mensaje, comprueba que viene del mismo número que escribió en la encuesta, lo confirma y le contesta "Listo". La pantalla se entera sola y suma los puntos.

- No usa plantillas ni necesita método de pago: los mensajes que llegan no cuestan y la respuesta de texto dentro de las 24 h tampoco.
- Se activa con `WHATSAPP_INBOUND_NUMBER` (el número de Cuéntanos como en wa.me, p. ej. `522285275231`) **y** `WHATSAPP_APP_SECRET` (sin la clave no se puede comprobar que el mensaje viene de Meta, y entonces cualquiera podría fingir un número).
- En **Plataforma → Conexiones**, **Revisar ahora** apunta los mensajes de la cuenta de WhatsApp a `/api/whatsapp/webhook` (con el token del usuario del sistema y `WHATSAPP_VERIFY_TOKEN`).
- **El número se confirma una sola vez por cadena** (de fábrica): después de confirmarlo (con el mensaje o con un código), para ganar puntos ya no se le vuelve a pedir, ni en la tablet ni en otro celular. **Canjear sí pide confirmar cada vez.** Cada negocio lo puede cambiar en **Puntos → Premios y configuración → Confirmar el celular con WhatsApp** ("Cada vez que gana puntos").
- **Canjear desde la tablet:** en la pantalla de mesa, **Canjear puntos** → celular del comensal → elige el premio → el comensal escanea el QR y manda el mensaje → se canjea (queda registrado como "Tablet · nombre").
- **Respuesta del bot:** al confirmar se le contesta "✅ ¡Listo!". Recibir los mensajes no cuesta, pero desde el 1 de octubre de 2026 Meta cobra las respuestas (y sin método de pago no las entrega). `WHATSAPP_INBOUND_REPLY=0` las apaga.
- El código dura 15 minutos. En el celular del comensal (QR) se recuerda el celular 90 días, igual que con el código.

## Variables en Railway

| Variable                   | De dónde sale                                                               |
| -------------------------- | --------------------------------------------------------------------------- |
| `WHATSAPP_TOKEN`           | Token del usuario del sistema                                               |
| `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp → Configuración de la API → _Identificador del número de teléfono_ |
| `WHATSAPP_OTP_TEMPLATE`    | `codigo_verificacion`                                                       |
| `WHATSAPP_OTP_LANG`        | `es_MX`                                                                     |
| `WHATSAPP_VERIFY_TOKEN`    | Cualquier texto largo aleatorio (el mismo en Meta)                          |
| `WHATSAPP_APP_SECRET`      | App → Configuración → Básica → _Clave secreta de la app_                    |

En cuanto `WHATSAPP_TOKEN` y `WHATSAPP_PHONE_NUMBER_ID` están puestas, la verificación se activa sola. Para apagarla, se borran.

`WHATSAPP_WABA_ID` (identificador de la cuenta de WhatsApp de Cuéntanos) permite que el servidor **cree solo la plantilla** `codigo_verificacion` si no existe, y que **Plataforma → Conexiones** muestre su estado, con los botones **Revisar ahora** y **Mandar código de prueba**.

**Si Meta rechaza un envío** (cuenta sin método de pago, plantilla que no existe o sin aprobar, token vencido…), los puntos no se traban: el comensal gana sin código y el personal canjea sin código, y se reintenta solo cada 10 minutos (o al momento con **Revisar ahora**). Si la plantilla no existe, en ese reintento se crea. Así, con las variables puestas, basta con agregar el método de pago en Meta: el siguiente intento crea la plantilla y, en cuanto Meta la aprueba, empiezan a llegar los códigos.

## Desarrollo

`WHATSAPP_DRY_RUN=1`: no manda mensajes; el código aparece en el log del servidor (`whatsapp.dry_run`).
