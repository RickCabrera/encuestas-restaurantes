# Instalar en una PC del restaurante (Windows)

`Cuentanos-Setup-X.Y.Z.exe` instala el sistema completo en una PC con Windows: la aplicación, su base de datos PostgreSQL y los respaldos. Las tablets y el panel se conectan a esa PC por la red local, en `http://IP-de-la-PC:3000`. No necesita internet para funcionar.

Es una alternativa a la versión en la nube ([DEPLOY.md](DEPLOY.md)), que no cambia.

## Antes de decidir: qué cambia respecto a la nube

- **Todo vive en la red del restaurante.** El panel solo se abre desde equipos conectados a esa red, no desde casa.
- **Los QR de mesa solo sirven si el teléfono del comensal está en el Wi-Fi del restaurante.** Las tablets no tienen ese problema.
- **No hay correo.** No llegan las alertas de calificación baja ni el correo de "olvidé mi contraseña". La contraseña de un administrador se restablece desde la PC (ver [Accesos directos](#accesos-directos)).
- **La conexión es `http`, sin cifrar.** Las contraseñas viajan en claro dentro de la red local. Usa una red con contraseña que no sea la de invitados.
- **La PC es el servidor.** Si está apagada, las tablets no pueden enviar respuestas (las guardan y las envían cuando vuelve) y una tablet que se reinicie no puede abrir la encuesta hasta que la PC responda.

## Requisitos

- Windows 10 (versión 1809 o posterior) o Windows 11, de 64 bits.
- Una cuenta con permisos de administrador.
- 2 GB libres en disco.
- La PC conectada a la red del restaurante (cable de preferencia) y encendida mientras el restaurante esté abierto.
- El puerto 3000 libre. Si otro programa lo usa, el instalador avisa y dice cuál.

## 1. Conseguir el instalador

En GitHub: **Actions → Instalador PC → la corrida más reciente → Artifacts**. Descarga `Cuentanos-Setup-X.Y.Z` y descomprime el `.zip`: trae el `Setup.exe` y un archivo `.sha256`.

El workflow corre con cada cambio en `installer/` y también con **Run workflow**. Para una versión con número propio, crea un tag: `git tag pc-v1.2.0 && git push origin pc-v1.2.0` genera `Cuentanos-Setup-1.2.0.exe`. Sin tag, la versión es `1.0.<número de corrida>`.

Antes de entregar el instalador, el workflow lo prueba en una máquina limpia: instala, actualiza encima, respalda, restaura, desinstala y reinstala.

Para comprobar que el archivo no se dañó al copiarlo, compara el resultado de este comando con el contenido del `.sha256`:

```powershell
Get-FileHash .\Cuentanos-Setup-1.2.0.exe -Algorithm SHA256
```

## 2. Instalar

1. Copia el `Setup.exe` a la PC y ábrelo con doble clic.
2. **Aviso de SmartScreen.** Windows muestra "Windows protegió su PC" porque el instalador no tiene firma de código (un certificado de pago). Toca **Más información** y luego **Ejecutar de todas formas**. Si el botón no aparece, haz clic derecho en el archivo → **Propiedades** → marca **Desbloquear** → **Aceptar**, y ábrelo otra vez. Algún antivirus puede pedir una confirmación parecida.
3. Acepta el aviso de permisos de administrador y sigue el asistente. La configuración tarda de uno a tres minutos.
4. La última pantalla trae marcadas dos casillas. Déjalas así y toca **Finalizar**:
   - **Abrir Cuéntanos** abre el sistema en su propia ventana. La primera vez te lleva directo a crear tu cadena y tu usuario maestro: escribes el nombre de la cadena, tu nombre, tu correo y una contraseña. No hay que copiar ningún enlace.
   - **Ver los datos de la instalación** abre la página **Listo**, con la dirección para las tablets.

El instalador deja el icono **Cuéntanos** en el Escritorio y en el menú Inicio (ver [Abrir el sistema](#abrir-el-sistema)).

Lo que hace el instalador:

- Crea la base de datos y sus tablas. No carga datos de ejemplo.
- Genera en esa PC un secreto de sesiones y una contraseña de base aleatorios, y los guarda en `C:\ProgramData\SobremesaEncuestas\.env`.
- Registra dos servicios de Windows que arrancan solos al encender la PC.
- Abre el puerto 3000 en el firewall de Windows, solo para redes privadas.
- Programa un respaldo diario de la base.
- Desactiva la suspensión de la PC cuando está conectada a la corriente (ver [Suspensión](#suspensión-de-la-pc)).

### La página "Listo"

Muestra la versión instalada y:

1. **La IP de la PC** en la red local.
2. **La dirección que se escribe en las tablets**, por ejemplo `http://192.168.1.50:3000`. Es también la dirección del panel desde otros equipos de la red. Hay un botón para copiarla, y el panel la repite en **Configuración → Tablets**.
3. **El botón grande "Abrir Cuéntanos"**: lleva al login, donde se entra con el correo y la contraseña de la cuenta del negocio en la web de Cuéntanos (ver "Licencia de la PC", más abajo). Ya no hay enlace de alta: las cadenas vienen de la nube.

La página solo la pueden leer los administradores de Windows; por eso se abre en una ventana propia y no en el navegador. Para verla de nuevo: menú Inicio → **Cuéntanos → Datos de la instalación (Listo)**.

El panel muestra la versión instalada al pie del menú lateral.

## Abrir el sistema

Doble clic en **Cuéntanos**, en el Escritorio o en el menú Inicio. No pide permisos de administrador.

- Se abre en una ventana propia, sin pestañas ni barra de direcciones (usa Microsoft Edge; si la PC no tiene Edge, abre el navegador predeterminado).
- Si todavía no hay ningún usuario, lleva a crear la cadena y el usuario maestro. Si ya hay, a iniciar sesión.
- Si la PC se acaba de encender y el sistema aún está arrancando, muestra **Iniciando…** y espera. Si los servicios estaban detenidos, los arranca. Si en minuto y medio no responde, lo dice y ofrece reintentar.
- La sesión es por dirección: entrar en esta ventana (`localhost`) no deja la sesión abierta en `http://IP-de-la-PC:3000`, ni al revés. Cada equipo inicia sesión una vez.

## 3. Poner la red como "Privada"

Windows suele marcar una red nueva como **Pública**, y en una red pública el firewall bloquea a las tablets aunque el sistema esté bien instalado. Si la página "Listo" muestra ese aviso, cámbiala:

**Windows 11**

1. **Configuración → Red e Internet**.
2. Con Wi-Fi: **Wi-Fi → Propiedades de (el nombre de tu red)**. Con cable: **Ethernet**.
3. En **Tipo de perfil de red** elige **Red privada**.

**Windows 10**

1. **Configuración → Red e Internet → Estado**.
2. Debajo del nombre de la red, **Propiedades**.
3. En **Perfil de red** elige **Privado**.

O desde PowerShell como administrador (cambia `Wi-Fi` por el nombre de tu conexión, que aparece con `Get-NetConnectionProfile`):

```powershell
Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private
```

Para confirmar que ya funciona, abre `http://IP-de-la-PC:3000/api/health` en el navegador de una tablet o de un teléfono conectado al mismo Wi-Fi. Debe responder `{"status":"ok", ...}`.

## 4. Fijar la IP en el router

Los QR impresos llevan la IP de la PC. Si el router le da otra IP a la PC, el panel y las tablets con la app 1.1 o posterior se ajustan solos ([Si la IP de la PC cambia](#si-la-ip-de-la-pc-cambia)), pero los QR ya impresos dejan de abrir. Por eso hay que **reservarla** en el router (una sola vez, al instalar):

1. En la PC abre **Símbolo del sistema** y escribe `ipconfig /all`. De la conexión que estás usando anota:
   - **Dirección física** (la MAC), por ejemplo `A4-5E-60-12-34-56`.
   - **Dirección IPv4**, la misma que muestra la página "Listo".
   - **Puerta de enlace predeterminada**, por ejemplo `192.168.1.1`: es la dirección del router.
2. En un navegador abre la dirección del router (`http://192.168.1.1`) y entra con su usuario y contraseña. Suelen estar en una etiqueta del propio router.
3. Busca la sección de **DHCP**. Según la marca se llama **Reserva de direcciones**, **Address Reservation**, **DHCP estático**, **Static Lease** o **Asignación de IP fija**.
4. Agrega una reserva con la MAC y la IP que anotaste. Guarda.
5. Reinicia la PC y revisa que la página "Listo" siga mostrando la misma IP.

Si la PC usa cable y Wi-Fi, reserva la conexión que va a usar siempre (de preferencia el cable) y desconecta la otra: cada una tiene su propia MAC y su propia IP.

Si no tienes acceso al router, la alternativa es poner una IP fija en Windows (**Configuración → Red e Internet → (tu conexión) → Asignación de IP → Editar → Manual**), con una dirección fuera del rango que reparte el router. Hazlo solo si sabes cuál es ese rango: una IP repetida en la red da fallas intermitentes.

## 5. Conectar las tablets

Instala la app de tablets ([TABLET-APK.md](TABLET-APK.md)) y en **Dirección del servidor** escribe la dirección para las tablets, con todo y `http://` y `:3000`. Está en la página "Listo" y en el panel, arriba de **Configuración → Tablets**, con un botón para copiarla. La app ya permite conexiones `http` en la red local. Después vincula cada tablet desde el panel: **Configuración → Tablets → Agregar tablet**.

## Si la IP de la PC cambia

Pasa cuando no se reservó la IP, se cambió el router o la PC se conectó por otra tarjeta de red. El router le da a la PC otra dirección (por ejemplo, de `192.168.0.101` a `192.168.0.100`).

Qué pasa solo, sin tocar nada:

- **El sistema usa la IP nueva.** El panel, la dirección para las tablets y los QR que se descarguen a partir de ahora salen con ella. La página "Listo" y el panel muestran un aviso con la IP anterior y la nueva.
- **Las tablets con la app 1.1 o posterior la encuentran solas.** Al no poder abrir la dirección anterior, buscan la PC en la misma red (solo aceptan el mismo servidor, reconocido por su identificador de instalación) y se cambian a la dirección nueva **sin volver a vincular y sin perder las respuestas pendientes**. Si alguien está contestando una encuesta, esperan a que la tablet quede libre. Tarda de unos segundos a un par de minutos.

Lo que hay que hacer a mano:

1. **Volver a imprimir los QR de mesa**: los anteriores llevan la IP vieja. O, mejor, devolverle a la PC la IP anterior reservándola en el router ([sección 4](#4-fijar-la-ip-en-el-router)) y reiniciar la PC: así los QR impresos vuelven a funcionar.
2. **Reservar la IP en el router** para que no se repita.
3. Para quitar el aviso: en el panel, botón **Entendido, ocultar aviso** (o, en la PC, el botón **Actualizar la IP** de la página "Listo", que guarda la IP nueva como la configurada).

Tablets con una app anterior a la 1.1: mantén presionadas las dos esquinas superiores 5 segundos, escribe el PIN, toca **Cambiar servidor**, escribe la dirección nueva y vuelve a vincular la tablet (**Tablets → Agregar tablet**). Las respuestas que tenía pendientes se quedan ligadas a la dirección anterior. Conviene actualizar la app ([TABLET-APK.md](TABLET-APK.md#actualizar)).

## Actualización automática

Desde la versión que trae el actualizador, **cada PC se actualiza sola de madrugada**; solo hay que instalar a mano esa primera vez.

- La tarea programada **Cuéntanos - Actualización** corre como SYSTEM todos los días entre las 3:00 y las 4:30 (la hora exacta es al azar, para que no bajen todas las PC a la vez), antes del respaldo de las 5:00, y también al encender la PC.
- **Nunca instala en horario de servicio:** solo de madrugada (2:00 a 6:00) o en los primeros 10 minutos después de encender la PC, cuando todavía nadie la usa. A cualquier otra hora no descarga nada y lo deja para la siguiente madrugada o el siguiente encendido. Así una PC que se apaga en la noche se actualiza al prenderla, mientras arranca, y no a media mañana.
- Lee `version.json` del release público [`pc-latest`](https://github.com/RickCabrera/encuestas-restaurantes/releases/tag/pc-latest). Lo publica el workflow **Instalador PC** solo desde `main` y solo si la prueba de humo pasó.
- Si hay una versión más nueva, descarga el `Setup.exe`, comprueba su SHA-256 y lo instala en silencio: es la misma actualización de abajo (respaldo `antes-de-actualizar`, migraciones pendientes, arranque). El sistema se detiene uno o dos minutos.
- Si una versión falla dos veces en una PC, no la vuelve a intentar: espera a la siguiente. Si el Setup falla, intenta dejar arriba los servicios.
- Bitácora: `C:\ProgramData\SobremesaEncuestas\logs\actualizador.log` (y `setup-<versión>.log`). Estado: `actualizador-estado.json`.
- **Desactivarla en una PC:** crea el archivo vacío `C:\ProgramData\SobremesaEncuestas\no-actualizar.flag`. Para actualizar en ese momento, a cualquier hora (como administrador): `powershell -ExecutionPolicy Bypass -File "C:\Program Files\Cuentanos\tools\actualizador.ps1" -Forzar`.
- **Actualizar ahora desde el panel:** cuando hay una versión nueva, el administrador ve en el panel de la PC el aviso con el botón **Actualizar ahora**. Lo instala en ese momento (el sistema se detiene uno o dos minutos; las tablets guardan las respuestas y las envían al volver). Cómo funciona: el panel corre con una cuenta limitada y no puede instalar, así que deja el archivo `C:\ProgramData\SobremesaEncuestas\pedidos\actualizar-ahora.flag`; la tarea **Cuéntanos - Actualizar ahora** (SYSTEM, cada minuto) lo ve, lo borra y corre el actualizador con `-Forzar`. Sin ese archivo la tarea termina en el acto, sin red ni bitácora. Con `no-actualizar.flag` tampoco instala.
- Los tags `pc-v*` no se publican en `pc-latest`: su versión quedaría por encima de las de `main` y las PC dejarían de actualizarse.

## Actualizar a una versión nueva

Descarga el `Setup.exe` nuevo y ábrelo en la misma PC, encima de la instalación existente. No desinstales antes.

El instalador:

1. Detiene la aplicación y la base.
2. Reemplaza los archivos del programa.
3. Hace un respaldo de seguridad (`backups\antes-de-actualizar-…dump`; conserva los tres más recientes).
4. Aplica solo las migraciones pendientes de la base.
5. Arranca todo de nuevo.

**Nunca vuelve a crear la base ni cambia el `.env`.** Se conservan los usuarios, las encuestas, las respuestas, las tablets vinculadas y las sesiones abiertas. Las tablets no necesitan ningún cambio; durante el minuto que dura, guardan las respuestas y las envían después.

Si la actualización falla, el mensaje indica la bitácora (`C:\ProgramData\SobremesaEncuestas\logs\instalacion.log`). Los datos no se tocan; corrige el problema y vuelve a ejecutar el instalador. Si el respaldo de seguridad no se puede hacer, la actualización se detiene antes de aplicar migraciones.

## Respaldos

Todos los días a las 5:00 (o al encender la PC, si a esa hora estaba apagada) se guarda una copia de la base en:

```
C:\ProgramData\SobremesaEncuestas\backups\encuestas-AAAAMMDD-HHMMSS.dump
```

Se conservan las 14 más recientes. La carpeta solo la pueden abrir los administradores de Windows.

**Los respaldos están en el mismo disco que la base.** Si el disco falla, se pierden los dos. Cada semana copia la carpeta `backups` a una USB o a una nube (OneDrive, Google Drive).

Para hacer un respaldo en el momento, en PowerShell como administrador:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\Cuéntanos\tools\backup.ps1"
```

### Restaurar un respaldo

Reemplaza el contenido actual de la base por el del respaldo. En PowerShell como administrador:

```powershell
$programa = "C:\Program Files\Cuéntanos"
$datos = "C:\ProgramData\SobremesaEncuestas"
$respaldo = "$datos\backups\encuestas-AAAAMMDD-HHMMSS.dump"   # el archivo que quieres restaurar

$cfg = @{}
Get-Content "$datos\.env" | ForEach-Object { if ($_ -match '^([A-Z_]+)=(.*)$') { $cfg[$Matches[1]] = $Matches[2] } }

Stop-Service SobremesaEncuestasApp
$env:PGPASSWORD = $cfg['LOCAL_DB_PASSWORD']
& "$programa\pgsql\bin\pg_restore.exe" -h 127.0.0.1 -p $cfg['LOCAL_DB_PORT'] -U $cfg['LOCAL_DB_USER'] -d $cfg['LOCAL_DB_NAME'] --clean --if-exists --no-owner --exit-on-error $respaldo
$env:PGPASSWORD = $null
Start-Service SobremesaEncuestasApp
```

### Mudarse a otra PC

1. Copia a una USB el respaldo más reciente de la PC vieja.
2. Instala Cuéntanos en la PC nueva.
3. Restaura el respaldo con los pasos de arriba.
4. Dale a la PC nueva la IP de la vieja (reserva en el router) y apaga la vieja. Así las tablets y los QR siguen funcionando sin cambios.

Los usuarios tendrán que iniciar sesión otra vez; las tablets siguen vinculadas.

## Accesos directos

En el menú Inicio, carpeta **Cuéntanos**. El primero es el de todos los días y no pide permisos; los demás son de mantenimiento y piden permisos de administrador de Windows.

| Acceso directo                              | Para qué                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cuéntanos**                               | Abre el sistema en su propia ventana. También está en el Escritorio. Ver [Abrir el sistema](#abrir-el-sistema).                                |
| **Datos de la instalación (Listo)**         | La página "Listo": versión, IP, dirección para las tablets, avisos y el botón para crear la cadena.                                            |
| **Restablecer contraseña de administrador** | Lista a los administradores del panel, pide el correo y la contraseña nueva (mínimo 8 caracteres). Cierra las sesiones abiertas de esa cuenta. |
| **Actualizar la IP**                        | Pone en el sistema la IP actual de la PC. Ver [Si la IP de la PC cambia](#si-la-ip-de-la-pc-cambia).                                           |

Para una contraseña olvidada de un gerente (no administrador), un administrador se la cambia desde el panel: **Usuarios**.

## Suspensión de la PC

Si la PC se duerme, las tablets se quedan sin servidor. Al instalar se desactivan la suspensión y la hibernación automáticas **con corriente** (no con batería). El valor anterior queda guardado y **se restaura al desinstalar**.

No cambia lo que hacen el botón de encendido ni cerrar la tapa de una laptop. Si es una laptop, revísalo en **Panel de control → Opciones de energía → Elegir el comportamiento del cierre de la tapa** y pon "No hacer nada" con corriente.

Para verlo o cambiarlo a mano: **Configuración → Sistema → Energía → Pantalla y suspensión**.

## Desinstalar

**Configuración → Aplicaciones → Cuéntanos → Desinstalar.** Pregunta si quieres **conservar los datos**:

- **Sí** (recomendado): quita el programa, los servicios, la regla del firewall y el respaldo programado, pero deja la base, el `.env` y los respaldos en `C:\ProgramData\SobremesaEncuestas`. Si vuelves a instalar, todo sigue ahí.
- **No**: pide una segunda confirmación y borra todo, incluidas las respuestas y los respaldos. No se puede deshacer.

En los dos casos se restaura la suspensión de la PC.

## Dónde está cada cosa

| Qué                                   | Dónde                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Programa (se reemplaza al actualizar) | `C:\Program Files\Cuéntanos\`                                                                                     |
| Configuración y secretos de la PC     | `C:\ProgramData\SobremesaEncuestas\.env`                                                                          |
| Base de datos                         | `C:\ProgramData\SobremesaEncuestas\pgdata\`                                                                       |
| Respaldos                             | `C:\ProgramData\SobremesaEncuestas\backups\`                                                                      |
| Bitácoras                             | `C:\ProgramData\SobremesaEncuestas\logs\` (`instalacion.log`, `respaldo.log`, las de cada servicio y `postgres\`) |
| Servicio de la aplicación             | `SobremesaEncuestasApp`, puerto 3000, cuenta `LocalService`                                                       |
| Servicio de la base                   | `SobremesaEncuestasDB`, cuenta `NetworkService`                                                                   |
| Respaldo diario                       | Programador de tareas → `Cuéntanos - Respaldo diario`                                                             |
| Regla del firewall                    | `Cuéntanos (puerto 3000)`, entrada, TCP 3000, perfil privado                                                      |
| Llave del acceso directo              | `C:\ProgramData\SobremesaEncuestas\publico\llave-inicio.txt` (la leen los usuarios de la PC)                      |

Seguridad:

- PostgreSQL solo acepta conexiones desde la propia PC (`127.0.0.1`), con contraseña, y usa el puerto 5433 (o el siguiente libre) para no chocar con otro PostgreSQL instalado. El puerto elegido queda en el `.env`.
- Ningún servicio corre como administrador ni como `LocalSystem`.
- El `.env`, los respaldos y la página "Listo" solo los leen los administradores de Windows y `SYSTEM`; el `.env`, además, la cuenta del servicio de la aplicación. **No copies el `.env` a otra PC ni lo compartas.**
- Los usuarios de la PC que no son administradores pueden **arrancar** los dos servicios (para que el acceso directo los levante si están detenidos), pero no detenerlos ni cambiarlos.
- El acceso directo entra por la dirección `/inicio`, que es la que decide si toca crear la cadena o iniciar sesión. Solo responde a la propia PC (no desde la red) y con una llave aleatoria guardada en ella. Mientras no exista ningún usuario, **cualquier persona con sesión de Windows en esa PC puede crear la cuenta maestra**: crea la tuya al terminar de instalar.

## Problemas comunes

| Síntoma                                                                             | Qué revisar                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| La tablet dice "No se pudo conectar con…" al guardar la dirección                   | Que esté en el mismo Wi-Fi que la PC, que la dirección lleve `http://` y `:3000`, y que la red de la PC esté como **Privada** ([sección 3](#3-poner-la-red-como-privada)). Algunos routers aíslan el Wi-Fi de invitados: no lo uses para las tablets.        |
| Funcionaba y de pronto todas las tablets dicen "Sin conexión"                       | Que la PC esté encendida y despierta. Si la IP cambió, las tablets con la app 1.1 o posterior la encuentran solas en un par de minutos; **Datos de la instalación (Listo)** muestra la IP actual. Ver [Si la IP de la PC cambia](#si-la-ip-de-la-pc-cambia). |
| El icono se queda en "Iniciando…" o dice "No se pudo iniciar"                       | Reinicia la PC. Si sigue, en **Servicios** de Windows `Cuéntanos - Base de datos` y `Cuéntanos - Aplicación` deben estar "En ejecución": inícialos en ese orden y revisa las bitácoras.                                                                      |
| Entré en la PC y en otro equipo me vuelve a pedir contraseña                        | Es normal: la sesión es por dirección (`localhost` en la PC, `http://IP:3000` en los demás).                                                                                                                                                                 |
| El instalador avisa que el puerto 3000 está ocupado                                 | Cierra o desinstala el programa que indica el aviso y vuelve a instalar.                                                                                                                                                                                     |
| "Los archivos se copiaron, pero la configuración no terminó"                        | Abre `C:\ProgramData\SobremesaEncuestas\logs\instalacion.log`: la última línea con `ERROR` dice el motivo. Vuelve a ejecutar el instalador después de corregirlo; retoma donde se quedó.                                                                     |
| Olvidé la contraseña del administrador                                              | Acceso directo **Restablecer contraseña de administrador**.                                                                                                                                                                                                  |
| El botón "Copiar" o la instalación como app (PWA) no funcionan igual que en la nube | Es por usar `http`. "Copiar" sí funciona; instalar la página como app y abrirla sin red, no. En las tablets usa la app Android.                                                                                                                              |

## Para quien mantiene el instalador

- Todo está en `installer/`. `installer\build.ps1 -Version 1.2.0` arma el paquete y, si Inno Setup 6 está instalado, el `Setup.exe` en `installer\build\out`. Con `-SkipSetup` solo arma el paquete; no instala nada en la PC donde corre.
- El acceso directo es `SobremesaEncuestas.exe`, un programa pequeño (`installer/launcher/Launcher.cs`) que `build.ps1` compila con el `csc.exe` que trae Windows; no agrega dependencias. El icono es `installer/assets/sobremesa.ico` (se regenera con `python installer/assets/make-icon.py`).
- `npm run test:e2e:local` prueba el paquete ya armado (`build.ps1 -SkipSetup`) por `localhost` y por la IP de la red: login, cookie de sesión, sección Tablets y `/inicio`. No instala nada; usa la base de E2E.
- `installer\smoke-test.ps1` **sí instala** servicios y PostgreSQL: es para el runner de GitHub Actions, no para una PC de trabajo.
- Las versiones de Node, PostgreSQL y WinSW, con su SHA-256, están en `installer/versions.json`. Para subir una versión menor cambia la URL y el hash.
- **No subas la versión mayor de PostgreSQL** (17 → 18) solo cambiando `versions.json`: la carpeta `pgdata` de las PCs instaladas es de la 17 y el instalador se niega a tocarla. Requiere un paso de migración (respaldo, base nueva y restauración).
- La versión instalable se compila con `APP_MODE=local`. Lo que cambia respecto a la nube está en `src/lib/app-mode.ts` y `next.config.ts`: cookie de sesión sin `secure`, sin HSTS, sin pausa nocturna de las tablets y salida `standalone`. Solo en ese modo existen la ruta `/inicio` y el recuadro "Dirección para las tablets" de la sección Tablets. El servicio arranca la app con `local-server.cjs`, que pone en `x-forwarded-for` la IP real de cada conexión.
- No cambies el `AppId` de `installer/setup.iss` ni los nombres de los servicios: son lo que permite actualizar encima.

## Modos: Nube, Solo en su PC y PC sincronizada

Cada cliente tiene un modo que se elige en la Administración (ficha del cliente → "Cuéntanos en su PC"). El cambio llega a la PC en unos minutos o la siguiente vez que alguien entra.

| Modo                         | Qué hace el .exe                                                                         | Datos                                                                                                    | Sin internet                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Nube** (base, recomendado) | Al entrar con la cuenta, abre la web (entrada de un solo uso) y se queda ahí             | Una sola base: la de la nube. Mismo panel en la PC y en la web. Las tablets usan la dirección de la nube | El panel no abre (las tablets siguen guardando respuestas y las mandan al volver) |
| **Solo en su PC**            | Usa la base de la PC                                                                     | Solo en la PC. En la web no se ve nada (sale un aviso)                                                   | Funciona hasta 7 días                                                             |
| **PC sincronizada**          | Usa la base de la PC y se sincroniza con la nube cada minuto (y con "Sincronizar ahora") | En los dos lados: lo que se cambia en la PC o en la web aparece en el otro                               | Funciona hasta 7 días; al volver el internet, se pone al día                      |

**Sincronización**: viajan restaurantes, usuarios (con su contraseña), asignaciones de gerentes, encuestas, preguntas, tablets, respuestas y borrados. Si el mismo dato se edita en los dos lados, gana el cambio más reciente. La nube solo acepta datos de la cadena de esa PC y nunca deja que una PC toque cuentas de la Administración. Si algo choca (p. ej. un slug que ya usa otro cliente) se salta y la barra de sincronización lo avisa. Para pasar de "Solo en su PC" a "Nube" sin perder datos: primero "PC sincronizada", "Sincronizar ahora" en la PC, y después "Nube".

## Licencia de la PC

La versión instalada no funciona sola: **se entra con las cuentas de la nube** (las de los clientes que se dan de alta en la Administración, `/plataforma`). Así nadie puede usar Cuéntanos con solo copiar el instalador, y cada negocio ve solo lo suyo.

- **Iniciar sesión:** el login de la PC valida el correo y la contraseña en la nube. La nube responde a qué cliente pertenece la cuenta y entrega la licencia de ese cliente para esta PC. En la PC, cada cliente tiene **su propia cadena** (`organizations.cloud_org_id`): la primera vez se crea, y la persona entra a la cadena de SU cliente, con su rol y la misma contraseña de la web.
- **Primera vez en una PC:** la activa un administrador del negocio. Un gerente de la nube solo puede entrar a una PC que su negocio ya activó.
- **Cuentas creadas en la PC** (p. ej. gerentes que el negocio agrega desde Usuarios): entran con su contraseña de la PC mientras la cadena tenga licencia vigente.
- **Cuentas que no existen en la nube** (o cadenas de antes de las licencias, sin cliente de la nube): no entran.
- **Renovación:** mientras se usa (panel, tablets o QR), cada cadena revisa con la nube cada 5 minutos y renueva su licencia; de paso manda un resumen (restaurantes, tablets, usuarios, respuestas) que se ve en la ficha del cliente. La licencia firmada vale 7 días: sin internet sigue funcionando ese tiempo.
- **Bloqueo:** si el cliente se desactiva en la Administración, o se da de baja esa PC (ficha del cliente → Instalaciones en PC), en unos minutos se cierra la sesión, las tablets de ese negocio se desvinculan con un aviso y su QR deja de recibir respuestas. Al reactivar al cliente o la PC, vuelve a funcionar.
- La licencia la firma la nube con `LICENSE_PRIVATE_KEY` y la PC la verifica con la llave pública incluida en el código: no se puede fabricar desde la PC. El servidor de licencias es `https://cuentanos.com.mx` (se puede cambiar con `LICENSE_SERVER_URL` en el `.env` de la PC).
