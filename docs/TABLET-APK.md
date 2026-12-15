# App Android para las tablets

La app de `android-tablet/` abre el modo tablet (`<servidor>/kiosk`) a pantalla completa. Sirve para dejar una tablet Android dedicada a las encuestas sin depender de Chrome:

- Pantalla siempre encendida, sin barras del sistema y con el botón atrás deshabilitado.
- Recuerda el servidor, la vinculación y las respuestas pendientes entre reinicios.
- Si no logra abrir el servidor muestra "Sin conexión, reintentando" y prueba de nuevo cada 10 segundos.
- Si el servidor es una PC de la red local y el router le cambia la IP, la app la vuelve a encontrar sola (ver [Si la PC cambia de IP](#si-la-pc-cambia-de-ip)).
- Funciona con `https://` y también con `http://` en la red local (la versión instalada en una PC: [INSTALAR-PC.md](INSTALAR-PC.md)).

Requiere Android 7 o posterior. El código de la app web no cambia: la tablet se vincula igual que en el navegador (ver [MANUAL.md](MANUAL.md#tablets-del-restaurante)).

## 1. Preparar la firma (una sola vez)

Android solo deja actualizar una app si el APK nuevo está firmado con la misma llave que el anterior. Esa llave (el keystore) **no se guarda en el repositorio**: vive en GitHub Secrets.

1. Genera el keystore en tu computadora (necesitas Java instalado):

   ```bash
   keytool -genkeypair -v -keystore cuentanos-tablet.jks -alias tablet \
     -keyalg RSA -keysize 2048 -validity 10000
   ```

   Te pedirá una contraseña y algunos datos. Si te pregunta por una contraseña distinta para la llave, usa la misma.

2. Conviértelo a texto base64:

   ```bash
   # macOS / Linux / Git Bash
   base64 -w 0 cuentanos-tablet.jks > cuentanos-tablet.jks.b64
   ```

   ```powershell
   # Windows PowerShell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("cuentanos-tablet.jks")) | Set-Content cuentanos-tablet.jks.b64
   ```

3. En GitHub: **Settings → Secrets and variables → Actions → New repository secret**. Crea estos cuatro:

   | Secret                      | Valor                                               |
   | --------------------------- | --------------------------------------------------- |
   | `ANDROID_KEYSTORE_BASE64`   | El contenido completo de `cuentanos-tablet.jks.b64` |
   | `ANDROID_KEYSTORE_PASSWORD` | La contraseña del keystore                          |
   | `ANDROID_KEY_ALIAS`         | `tablet`                                            |
   | `ANDROID_KEY_PASSWORD`      | La contraseña de la llave (normalmente la misma)    |

4. Guarda el archivo `.jks` y su contraseña en un lugar seguro fuera del repositorio (un gestor de contraseñas) y borra el `.b64`.

**Si pierdes el keystore no podrás actualizar la app:** habría que desinstalarla en cada tablet, instalar la nueva y volver a vincular. El `.gitignore` ya ignora `*.jks` y `*.keystore` para que no se suban por accidente.

## 2. Compilar el APK

El workflow **APK tablet** (`.github/workflows/android-apk.yml`) compila el APK firmado y lo sube como artifact. Corre:

- Con cada push a `main` o a `apk-tablet` que cambie `android-tablet/` o el propio workflow.
- Al subir un tag `tablet-v*`. El tag define la versión: `tablet-v1.2.0` produce la versión `1.2.0`.
- A mano, en cualquier rama: **Actions → APK tablet → Run workflow** y elige la rama. GitHub solo muestra este botón cuando el workflow ya existe en la rama por defecto (`main`); mientras no se haya hecho el merge, usa el push a `apk-tablet`.

Para descargarlo: **Actions → APK tablet →** la ejecución más reciente **→ Artifacts**. El zip trae el `.apk` y un `.sha256` para comprobar la descarga. Los artifacts se conservan 90 días.

Si faltan los secrets de firma, el workflow falla y dice cuáles faltan; nunca publica un APK sin firmar.

Cada APK lleva dos números, visibles en la pantalla del servidor y en el menú de la app como `Versión 1.1.0 (37)`:

- **Nombre de versión** (`1.1.0`): viene del tag, o es `1.1.0` si se compiló sin tag.
- **Número de compilación** (`37`): el número de ejecución del workflow. Siempre crece, así que un APK más nuevo se instala encima del anterior.

### Compilar en tu computadora

Con Android Studio (o JDK 17+ y el SDK de Android) instalado:

```bash
cd android-tablet
./gradlew assembleDebug
```

El APK queda en `app/build/outputs/apk/debug/`. Es una compilación de prueba, firmada con una llave distinta: no se puede instalar encima de la versión firmada por el workflow.

### Pruebas de la app

```bash
cd android-tablet
./gradlew testDebugUnitTest            # geometría del gesto de dos esquinas; también corre en el workflow
./gradlew connectedDebugAndroidTest    # necesita un emulador abierto o una tablet conectada por adb
```

La segunda hace los dos gestos (menú del personal y menú de la app) con la pantalla sin fijar, fijada, y después de rechazar el aviso de Android. Desinstala la app del equipo donde corre: úsala en un emulador, no en una tablet en servicio.

## 3. Instalar en la tablet

1. Copia el `.apk` a la tablet (USB, correo o una liga de descarga) y ábrelo. Android pedirá permitir la instalación desde esa fuente: acéptalo.

   Con cable y `adb`: `adb install cuentanos-tablet-1.1.0-37.apk`

2. Abre **Cuéntanos Tablet**. Se conecta sola a la nube, `https://cuentanos.com.mx`: no hay que escribir nada.

   Solo si el restaurante usa una PC propia: mantén presionadas 5 segundos las dos esquinas de arriba, entra con el PIN, toca **Cambiar servidor** y escribe la dirección de la PC (por ejemplo `http://192.168.1.50:3000`). Para regresar a la nube, en esa misma pantalla toca **Usar la nube (cuentanos.com.mx)**.

   Las tablets que tenían guardada la dirección anterior de la nube (Railway o `encuestas.sitirt.mx`) se pasan solas a `cuentanos.com.mx` al actualizar la app, sin desvincularse. Las que tenían una PC la conservan.

   En **Cambiar servidor**, toca **Guardar y conectar**. La app comprueba que la dirección responda (`/api/health`) antes de guardarla; si no responde, dice por qué y no guarda nada. Si escribes la dirección sin `https://` o `http://`, prueba primero la versión segura.

3. La primera vez Android muestra el aviso "Viendo en pantalla completa". Toca **Entendido**; no vuelve a salir.

4. Vincula la tablet: en el panel, **Configuración → Tablets → Agregar tablet**, y escribe en la tablet el código de 6 dígitos.

5. Deja la tablet conectada a la corriente.

### Actualizar

Instala el APK nuevo encima del anterior. Se conservan el servidor, la vinculación y las respuestas pendientes de enviar.

## Actualización automática de la app

Desde la versión que trae esta función, **la tablet se actualiza sola**; solo hay que instalar a mano esa primera vez.

- El workflow **APK tablet** publica cada APK de `main` en el release público [`tablet-latest`](https://github.com/RickCabrera/encuestas-restaurantes/releases/tag/tablet-latest), con su `version.json` (`versionCode`, `archivo`, `sha256`).
- La app lo revisa al abrir y cada 3 horas. Si hay un `versionCode` mayor, descarga el APK, comprueba su SHA-256 (y Android, que venga firmado con la misma llave) y lo instala.
- **Con bloqueo total (device owner):** se instala sola, sin que nadie toque nada, de 2:00 a 5:00 y solo si nadie ha tocado la tablet en 5 minutos. Al terminar, la encuesta vuelve a abrirse sola. Las respuestas pendientes no se pierden.
- **Sin bloqueo total:** Android exige confirmar cada instalación en pantalla, así que no se instala sola (para no sacar avisos frente a los clientes). En el **menú de la app** aparece "Hay una versión nueva" y la opción **Buscar e instalar actualización**. La primera vez Android pide permitir que la app instale sus actualizaciones: si la pantalla está fijada, desbloquéala antes.
- En cualquier tablet, **Buscar e instalar actualización** la instala en ese momento.

## 4. Uso diario

- **Menú del personal** (el de siempre): esquina superior izquierda, 3 segundos, con el PIN del restaurante. Actualiza la encuesta, envía pendientes o desvincula la tablet.
- **Menú de la app**: mantén presionadas **las dos esquinas superiores a la vez durante 5 segundos** y escribe el PIN del restaurante. Muestra el servidor, la versión y el **Estado del bloqueo** (si la tablet tiene el bloqueo total y si la pantalla está fijada), y permite:
  - **Recargar la encuesta**.
  - **Cambiar servidor**: abre la pantalla de dirección con la actual escrita. Si escribes la nueva IP del **mismo** servidor, la tablet sigue vinculada y pasa sus respuestas pendientes. Si es **otro** servidor, avisa de las respuestas sin enviar (se quedan guardadas en la tablet, pero solo se envían al volver a la dirección anterior) y la tablet empieza sin vincular y pide código.
  - **Desvincular esta tablet**: para pasarla a otro restaurante o a otra cadena del mismo servidor (ver [Pasar la tablet a otro restaurante](#pasar-la-tablet-a-otro-restaurante-o-cadena)).
  - **Bloquear tablet** / **Desbloquear tablet**: fija la app en pantalla o la suelta. Es un bloqueo básico, para demos (ver [sección 5](#fijar-pantalla-bloquear-tablet)).
  - **Quitar el bloqueo total**: solo aparece si la tablet es device owner.

  Pon los dos dedos al mismo tiempo. Si dejas uno solo en la esquina izquierda más de 3 segundos se abre el menú del personal; ciérralo e inténtalo otra vez.

  Si la tablet todavía no está vinculada no hay PIN que pedir, y el menú de la app abre directo.

  Los dos menús comprueban con el servidor que la tablet siga vinculada antes de pedir el PIN. El menú de la app nunca espera más de un segundo: si el servidor no contesta, abre con el PIN que ya tenía guardado.

- **Sin conexión.** Con la encuesta ya abierta, la tablet sigue recibiendo respuestas sin internet y las envía cuando vuelve (igual que en el navegador). La pantalla "Sin conexión, reintentando" solo aparece cuando la app no logra abrir el servidor, por ejemplo al encenderla sin red. Desde esa pantalla también funciona el gesto de las dos esquinas, por si la dirección cambió.

  Con un servidor `http://` en red local la tablet no puede arrancar sin red (el navegador solo guarda la página para uso sin conexión cuando la dirección es `https://`). Una vez abierta, sí sigue funcionando si la red se cae.

### Si la PC cambia de IP

Solo para la versión instalada en una PC ([INSTALAR-PC.md](INSTALAR-PC.md)), con la app 1.1 o posterior:

- La app recuerda el **identificador de instalación** del servidor (lo publica `/api/health`). Lo guarda al configurar la dirección o, en tablets configuradas con una app anterior, la primera vez que el servidor responde después de actualizar.
- Cada minuto comprueba que el servidor siga en su dirección. Si dos veces seguidas no responde, o si la página no abre, busca en la misma red (la /24 de la dirección anterior y la de la tablet, mismo puerto) un servidor con ese identificador. Nunca se conecta a otro servidor de encuestas que esté en la red.
- Al encontrarlo, espera a que nadie esté usando la tablet (45 segundos sin toques) y se cambia: pasa a la dirección nueva el token de la tablet, su configuración y las respuestas sin enviar. **No hay que volver a vincular.**
- Si la PC quedó en otra red (otra /24) o en otro puerto, no la encuentra: usa **Cambiar servidor** y escribe la dirección nueva. Si es el mismo servidor, la tablet sigue vinculada igual.

### Pasar la tablet a otro restaurante o cadena

1. En la tablet, abre el menú del personal o el menú de la app y toca **Desvincular esta tablet**.
2. La tablet intenta enviar primero las respuestas pendientes. Si no puede (sin internet), dice cuántas se perderían y pregunta otra vez; puedes cancelar y reintentar con conexión.
3. Al confirmar, la tablet vuelve a **Vincular tablet** y en el panel aparece como "Sin vincular".
4. En el panel del restaurante o la cadena nueva: **Tablets → Agregar tablet**, y escribe ese código en la tablet.

Si la desvinculas o la eliminas **desde el panel**, la tablet lo nota sola y vuelve a pedir código: al iniciar la siguiente encuesta, al abrir cualquiera de los dos menús, al volver la app a primer plano, o en la siguiente consulta automática (cada 30 minutos en la nube, cada minuto en la versión instalada en PC).

Si la página de la encuesta no está abierta ("Sin conexión, reintentando"), **Desvincular esta tablet** solo borra lo guardado en la tablet; en el panel seguirá como vinculada hasta que la desvincules ahí.

## 5. Bloquear la tablet

La app oculta las barras del sistema, pero Android no deja que una app normal bloquee los botones Inicio y Recientes: deslizando desde el borde de la pantalla reaparecen. Hay tres niveles, de menos a más.

**Para una tablet de restaurante, usa el [bloqueo total (device owner)](#bloqueo-total-device-owner).** Es el único sin aviso de Android y sin gesto de salida: solo se sale desde el menú de la app, con el PIN del restaurante. **Bloquear tablet** (fijar pantalla) es un bloqueo básico, solo para una demo o un equipo prestado que no se puede restablecer.

### ¿Qué bloqueo uso?

| Bloqueo                                          | Qué impide                                                                                                                       | Qué no impide                                                                        | Al reiniciar la tablet                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Solo pantalla de inicio                          | Que el botón Inicio saque de la encuesta.                                                                                        | Recientes, notificaciones y Ajustes.                                                 | La app abre sola. No hay que hacer nada.                                                   |
| Fijar pantalla (**Bloquear tablet**)             | Inicio, Recientes y notificaciones. Con PIN de pantalla y "Pedir PIN para desfijar", salir exige el PIN de la tablet.            | Apagar o reiniciar. Sin PIN de pantalla, cualquiera desfija con el gesto de Android. | Se pierde la fijación. La app vuelve a pedirla al abrirse y alguien debe aceptar el aviso. |
| **Bloqueo total (device owner)**: el recomendado | Todo lo anterior, sin aviso de Android y sin gesto de salida. Solo se quita desde el menú de la app, con el PIN del restaurante. | Nada relevante. A cambio exige restablecer la tablet de fábrica para activarlo.      | La app abre sola y queda bloqueada sin que nadie toque nada.                               |

El menú de la app dice cuál tiene la tablet, en **Estado del bloqueo**: "Bloqueo total (device owner): sí/no" y "Pantalla fijada: sí/no".

### Fijar pantalla (Bloquear tablet)

**Solo para demos o equipos prestados.** La app puede pedirle a Android que la fije en pantalla, sin restablecer la tablet ni usar una computadora. Mientras está fijada no funcionan Inicio, Recientes ni las notificaciones, pero se puede salir con el gesto de Android; el menú de la app lo recuerda con el aviso "Bloqueo básico" y lo repite antes de bloquear.

**Preparar la tablet (una sola vez):**

1. **Ponle un PIN de pantalla a la tablet**: **Ajustes → Seguridad → Bloqueo de pantalla → PIN**. Que no sea el PIN del restaurante: ese lo conoce más gente.
2. Activa **Ajustes → Seguridad → Fijar apps** y, dentro, **Pedir PIN para desfijar**. El nombre y el lugar cambian según la marca ("Fijar pantalla", "Fijar ventanas" en Samsung, a veces dentro de "Más ajustes de seguridad"); lo más rápido es buscar "fijar" en Ajustes.
3. Deja la app como pantalla de inicio (ver [abajo](#usarla-como-pantalla-de-inicio)). Sin esto, la app no abre sola al reiniciar la tablet y nadie vuelve a pedir el bloqueo hasta que alguien la abra.

**Activarlo:**

1. Abre el menú de la app (dos esquinas, 5 segundos, PIN del restaurante) y toca **Bloquear tablet**.
2. La app avisa que es un bloqueo básico. Toca **Bloquear**.
3. Android muestra su aviso de que la app quedará fijada. Toca **Entendido** (o **Iniciar**, según la versión).

La app recuerda que la dejaste bloqueada: cuando vuelve a primer plano sin estar fijada (después de un reinicio, o si alguien la desfijó) muestra otra vez el aviso de Android, una sola vez.

Mientras ese aviso está abierto tapa la encuesta y hay que responderlo. La app no abre ningún menú debajo; si hiciste el gesto del menú de la app, lo abre en cuanto el aviso se cierra. Si alguien responde **No, gracias**, la app olvida el bloqueo y no vuelve a mostrar el aviso al regresar: para bloquear de nuevo hay que tocar **Bloquear tablet**.

**Quitarlo:** menú de la app → **Desbloquear tablet**. Si activaste "Pedir PIN para desfijar", la tablet pasa a su pantalla de bloqueo y pide el PIN de la tablet.

**Límites frente al bloqueo total:**

- **Android siempre pide confirmación.** Una app normal no puede fijarse sola, así que después de cada reinicio alguien del personal tiene que aceptar el aviso.
- **Sin PIN de pantalla casi no protege.** Cualquiera puede desfijar con el gesto de Android (mantener Atrás y Recientes, o deslizar hacia arriba y mantener), y Android mismo muestra cómo hacerlo cuando alguien toca Atrás o Inicio. Con PIN y "Pedir PIN para desfijar", ese gesto solo lleva a la pantalla de bloqueo.
- **Con PIN de pantalla, tras un reinicio la tablet se queda en la pantalla de bloqueo** hasta que alguien escriba el PIN. La encuesta no vuelve sola.
- **El botón de encendido sigue funcionando**: se puede apagar o reiniciar la tablet.
- **Depende de la marca.** Algunas tablets (ciertas Xiaomi, Huawei o Amazon Fire) esconden o quitan esta función. Si la tablet no la permite, la app lo avisa y sigue funcionando sin bloqueo.

Si la tablet es device owner estas opciones no aparecen: ya tiene el bloqueo total.

### Usarla como pantalla de inicio

Presiona el botón Inicio; Android pregunta qué app usar como inicio. Elige **Cuéntanos Tablet → Siempre**. Desde entonces el botón Inicio regresa a la encuesta y la app abre sola al encender la tablet.

Para deshacerlo: **Ajustes → Apps → Apps predeterminadas → App de inicio**.

Esto no bloquea Recientes ni las notificaciones: alguien con intención todavía puede llegar a Ajustes. Combínalo con **Bloquear tablet** para cerrar esa puerta.

### Bloqueo total (device owner)

**Es el bloqueo recomendado para las tablets de un restaurante.** Registrar la app como "propietaria del dispositivo" le permite a Android bloquear de verdad la tablet: sin Inicio, sin Recientes, sin notificaciones, sin aviso de Android y sin gesto de salida, y la app vuelve a abrir sola y bloqueada al reiniciar. Solo se quita desde el menú de la app, con el PIN del restaurante.

**Antes de hacerlo, toma en cuenta:**

- **Requiere restablecer la tablet de fábrica.** Android solo acepta un device owner en un equipo recién restablecido, así que se borra todo lo que tenga.
- **La tablet no puede tener ninguna cuenta agregada.** Durante la configuración inicial, omite el paso de la cuenta de Google. Si ya agregaste una, el comando falla y hay que restablecer otra vez.
- Mientras la app sea device owner **no se puede desinstalar**. Sí se puede actualizar instalando un APK nuevo encima.
- La tablet queda dedicada a las encuestas. Para usarla en otra cosa hay que quitar el bloqueo (abajo) o restablecerla de fábrica.

Necesitas una computadora con `adb` (viene en las [platform-tools de Android](https://developer.android.com/tools/releases/platform-tools)), un cable USB y el `.apk`.

**Pasos, en este orden:**

1. **Restablece la tablet de fábrica**: **Ajustes → Sistema → Opciones de restablecimiento → Borrar todos los datos**.
2. Termina la configuración inicial **sin agregar ninguna cuenta de Google** (toca "Omitir" o "Configurar sin conexión"). El Wi-Fi sí puedes configurarlo. Tampoco agregues cuentas de la marca (Samsung, Xiaomi).
3. **Activa la depuración por USB**: **Ajustes → Acerca de la tablet →** toca 7 veces **Número de compilación**; después, en **Ajustes → Sistema → Opciones para desarrolladores**, enciende **Depuración por USB**.
4. Conecta la tablet a la computadora y acepta en la tablet el aviso "¿Permitir depuración por USB?". Comprueba que la computadora la ve:

   ```bash
   adb devices
   ```

   Debe aparecer una línea que termina en `device` (no en `unauthorized`).

5. Instala la app y regístrala como device owner. El comando es exactamente este:

   ```bash
   adb install cuentanos-tablet-1.1.0-37.apk
   adb shell dpm set-device-owner mx.sitirt.encuestas.tablet/.AdminReceiver
   ```

   Debe responder `Success: Device owner set to package mx.sitirt.encuestas.tablet`. Si dice `Not allowed to set the device owner because there are already some accounts on the device`, quedó una cuenta agregada: quítala en **Ajustes → Cuentas** o restablece otra vez.

6. **Comprueba que quedó:**

   ```bash
   adb shell dumpsys device_policy
   ```

   Cerca del principio debe decir `Device Owner:` con `mx.sitirt.encuestas.tablet`. Sin computadora: en el menú de la app, **Estado del bloqueo** debe decir "Bloqueo total (device owner): sí".

7. Abre la app. Desde ese momento queda fija en pantalla y como pantalla de inicio, sin aviso de Android. Configura el servidor y vincula la tablet como en la sección 3. Comprueba que Inicio y Recientes no hacen nada y que no baja la barra de notificaciones.
8. Apaga la depuración por USB.

Si nadie recuerda el PIN del restaurante, cámbialo en el panel (la tablet lo toma al conectarse). Si la tablet ya no puede conectarse a su servidor, la única salida es restablecerla de fábrica desde el modo de recuperación (apagada, botón de encendido + volumen; cambia según la marca).

**Quitar el bloqueo total:** abre el menú de la app (dos esquinas, 5 segundos, PIN del restaurante) y toca **Quitar el bloqueo total**. La app deja de ser device owner y la tablet vuelve a ser una tablet normal; después ya se puede desinstalar. Para activarlo de nuevo hay que repetir todo el proceso, con restablecimiento incluido. Al quitarlo también se olvida el "Bloquear tablet" que hubiera quedado guardado.

## 6. Problemas comunes

| Síntoma                                                | Qué revisar                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "No se pudo conectar con…" al guardar la dirección     | Que la tablet tenga Wi-Fi, que la dirección esté bien escrita y, en red local, que incluya el puerto (`:3000`) y que la tablet esté en la misma red que el servidor.                                                                                                                                                         |
| "…respondió, pero no es un servidor de encuestas"      | La dirección apunta a otro sitio o a otro puerto. Abre `<dirección>/api/health` en un navegador: debe mostrar `{"status":"ok",…}`.                                                                                                                                                                                           |
| "Sin conexión, reintentando" que no se quita           | El servidor está apagado, o cambió de dirección y la app no lo encontró en la red (otra red o puerto). Mantén las dos esquinas 5 segundos para cambiarla.                                                                                                                                                                    |
| Se abre el menú del personal en vez del menú de la app | Los dos dedos no tocaron a la vez. Cierra el menú e inténtalo de nuevo.                                                                                                                                                                                                                                                      |
| Nadie recuerda el PIN y hay que cambiar el servidor    | Cambia el PIN del restaurante en el panel; la tablet lo toma la siguiente vez que se conecte al servidor actual. Si ese servidor ya no existe, borra los datos de la app (**Ajustes → Apps → Cuéntanos Tablet → Almacenamiento → Borrar datos**) y configúrala de nuevo. Se pierden las respuestas que no se habían enviado. |
| "App no instalada" al actualizar                       | El APK está firmado con otra llave (por ejemplo, una compilación de prueba). Usa el APK del workflow.                                                                                                                                                                                                                        |
| El workflow falla en "Comprobar secrets de firma"      | Falta alguno de los cuatro secrets de la sección 1.                                                                                                                                                                                                                                                                          |
| Las barras del sistema reaparecen al deslizar          | Es el comportamiento normal de Android y se ocultan solas. Para impedirlo, usa **Bloquear tablet** o el bloqueo total.                                                                                                                                                                                                       |
| No responde nada y hay un aviso de Android en pantalla | Es el aviso de fijar la pantalla: tapa la app hasta que alguien toca **Entendido** o **No, gracias**.                                                                                                                                                                                                                        |
| La tablet pide un PIN que nadie conoce                 | Es el PIN del restaurante al que está vinculada. Si la desvinculas desde el panel, la tablet lo nota al abrir el menú y deja de pedirlo.                                                                                                                                                                                     |
| "Pantalla fijada: no" aunque la habías bloqueado       | Alguien respondió "No, gracias" al aviso de Android, o la tablet no permite fijar apps. Toca **Bloquear tablet** y acepta el aviso. Si no aparece ningún aviso, revisa que "Fijar apps" exista y esté activado en Ajustes.                                                                                                   |
| Cualquiera puede salir de la app aunque esté bloqueada | Falta el PIN de pantalla o la opción "Pedir PIN para desfijar" (sección 5).                                                                                                                                                                                                                                                  |
| Tras reiniciar, la tablet no vuelve a la encuesta      | Con PIN de pantalla hay que escribirlo primero. Después, la app solo abre sola si es la pantalla de inicio, y alguien debe aceptar el aviso de fijar.                                                                                                                                                                        |
