# Prueba de humo del Setup.exe. INSTALA servicios y PostgreSQL en la maquina donde corre:
# es para el runner de GitHub Actions (.github/workflows/instalador-pc.yml), no para tu PC.
#
# Instala, comprueba, respalda, instala encima (actualizacion), restaura, desinstala conservando datos,
# reinstala sobre esos datos y al final borra todo.
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Version
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Setup = (Resolve-Path $Setup).Path
$Data = Join-Path $env:ProgramData 'SobremesaEncuestas'
$App = Join-Path $env:ProgramFiles 'Cuentanos'
# Este archivo se ejecuta sin BOM: Windows PowerShell 5.1 lo lee como ANSI, asi que la "e" con acento va por codigo.
$Nombre = "Cu$([char]0x00E9)ntanos"
$Logs = Join-Path $(if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }) 'instalador-logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
$AdminsAndSystem = @('S-1-5-18', 'S-1-5-32-544')
Add-Type -AssemblyName System.Drawing

function Check([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw "FALLO: $Message" }
  Write-Host "  ok  $Message"
}

function Section([string]$Text) { Write-Host "`n=== $Text ===" }

function Invoke-Setup([string]$Name) {
  $p = Start-Process -FilePath $Setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=$Logs\$Name.log") -Wait -PassThru
  Check ($p.ExitCode -eq 0) "Setup ($Name) termina con codigo 0 (fue $($p.ExitCode))"
}

function Invoke-Uninstall {
  $uninstaller = Join-Path $App 'unins000.exe'
  Check (Test-Path $uninstaller) 'Existe el desinstalador'
  Start-Process -FilePath $uninstaller -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') -Wait
  for ($i = 0; $i -lt 60 -and (Test-Path $uninstaller); $i++) { Start-Sleep -Seconds 2 }
  Check (-not (Test-Path $uninstaller)) 'El desinstalador termino'
}

function Read-Env {
  $values = @{}
  foreach ($line in [System.IO.File]::ReadAllLines((Join-Path $Data '.env'))) {
    if ($line -match '^([A-Z_]+)=(.*)$') { $values[$Matches[1]] = $Matches[2] }
  }
  return $values
}

function Invoke-Sql([string]$Sql) {
  $values = Read-Env
  $env:PGPASSWORD = $values['LOCAL_DB_PASSWORD']
  try {
    $out = & (Join-Path $App 'pgsql\bin\psql.exe') -h 127.0.0.1 -p $values['LOCAL_DB_PORT'] -U $values['LOCAL_DB_USER'] -d $values['LOCAL_DB_NAME'] -v ON_ERROR_STOP=1 -tA -c $Sql
    if ($LASTEXITCODE -ne 0) { throw "psql fallo: $Sql" }
    return ($out | Out-String).Trim()
  } finally {
    $env:PGPASSWORD = $null
  }
}

function Get-Sids([string]$Path) {
  return @((Get-Acl -Path $Path).Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)
}

function Check-OnlyAdmins([string]$Path) {
  $sids = Get-Sids $Path
  $extra = @($sids | Where-Object { $AdminsAndSystem -notcontains $_ })
  Check ($extra.Count -eq 0) "$Path solo lo leen Administradores y SYSTEM ($($sids -join ', '))"
}

# Pide una direccion sin seguir redirecciones: devuelve el codigo y a donde manda.
function Get-Response([string]$Url, [hashtable]$Headers = @{}) {
  $request = [System.Net.HttpWebRequest]::Create($Url)
  $request.AllowAutoRedirect = $false
  $request.Timeout = 15000
  $request.Proxy = $null
  foreach ($name in $Headers.Keys) { $request.Headers.Add($name, $Headers[$name]) }
  try {
    $response = $request.GetResponse()
  } catch [System.Net.WebException] {
    $response = $_.Exception.Response
    if (-not $response) { throw }
  }
  $result = [pscustomobject]@{ Status = [int]$response.StatusCode; Location = $response.Headers['Location'] }
  $response.Close()
  return $result
}

# El acceso directo "Cuentanos": lanzador, iconos, llave de /inicio y permiso de arranque.
function Check-Launcher {
  $launcher = Join-Path $App 'SobremesaEncuestas.exe'
  Check (Test-Path $launcher) 'Existe el lanzador SobremesaEncuestas.exe'
  $shell = New-Object -ComObject WScript.Shell
  $shortcuts = @{
    'Escritorio'  = Join-Path $env:PUBLIC "Desktop\$Nombre.lnk"
    'menu Inicio' = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\$Nombre\$Nombre.lnk"
  }
  foreach ($where in $shortcuts.Keys) {
    Check (Test-Path $shortcuts[$where]) "Acceso directo en $where"
    Check ($shell.CreateShortcut($shortcuts[$where]).TargetPath -eq $launcher) "El acceso directo de $where abre el lanzador"
  }
  Check ([System.Drawing.Icon]::ExtractAssociatedIcon($launcher).Width -gt 0) 'El lanzador trae icono'

  $values = Read-Env
  $key = $values['LOCAL_SETUP_KEY']
  Check ($key.Length -ge 64) 'Llave de /inicio aleatoria en el .env'
  Check (([System.IO.File]::ReadAllText((Join-Path $Data 'publico\llave-inicio.txt'))).Trim() -eq $key) 'La llave esta donde la lee el acceso directo'
  Check ((Get-Sids (Join-Path $Data 'publico')) -contains 'S-1-5-32-545') 'Los usuarios de la PC pueden leer publico\'

  foreach ($name in @('SobremesaEncuestasDB', 'SobremesaEncuestasApp')) {
    $sddl = ((& sc.exe sdshow $name) -join '') -replace '\s', ''
    $forUsers = @([regex]::Matches($sddl, '[(][^()]*;;;BU[)]') | ForEach-Object { $_.Value })
    Check ($forUsers.Count -eq 1 -and $forUsers[0] -eq '(A;;LCRP;;;BU)') "Los usuarios pueden arrancar $name y nada mas ($($forUsers -join ' '))"
  }

  $print = Join-Path $Logs 'lanzador.txt'
  $p = Start-Process -FilePath $launcher -ArgumentList "--print=$print" -Wait -PassThru
  Check ($p.ExitCode -eq 0) 'El lanzador corre'
  $printed = Get-Content $print -Raw
  Check ($printed -match [regex]::Escape("url=http://localhost:3000/inicio?llave=$key")) 'El lanzador abre /inicio con la llave'
  Check ($printed -match 'salud=ok') 'El lanzador ve la app arriba'
  Remove-Item $print -Force
}

# /inicio solo atiende a la propia PC y con la llave.
function Check-Inicio([string]$ExpectedLocation) {
  $values = Read-Env
  $key = $values['LOCAL_SETUP_KEY']
  $r = Get-Response "http://127.0.0.1:3000/inicio?llave=$key"
  Check ($r.Status -eq 307 -and $r.Location -match $ExpectedLocation) "/inicio con llave desde la PC manda a $($r.Location -replace 'codigo=.*', 'codigo=...')"
  Check ((Get-Response 'http://127.0.0.1:3000/inicio').Status -eq 404) '/inicio sin llave: 404'
  Check ((Get-Response ("http://127.0.0.1:3000/inicio?llave=" + ('0' * 64))).Status -eq 404) '/inicio con otra llave: 404'
  $lan = $values['APP_URL']
  Check ((Get-Response "$lan/inicio?llave=$key").Status -eq 404) "/inicio por la IP de la red ($lan): 404 aunque traiga la llave"
  Check ((Get-Response "$lan/inicio?llave=$key" @{ 'X-Forwarded-For' = '127.0.0.1' }).Status -eq 404) '/inicio por la red fingiendo ser la PC (X-Forwarded-For): 404'
}

function Check-Running([bool]$IsUpdate) {
  $state = Get-Content (Join-Path $Data 'instalacion-estado.json') -Raw | ConvertFrom-Json
  Check ($state.ok -eq $true) "install.ps1 termino bien ($($state.error))"
  Check ($state.version -eq $Version) "Version instalada $($state.version)"
  Check ($state.update -eq $IsUpdate) "Detectado como actualizacion: $IsUpdate"

  $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health'
  Check ($health.StatusCode -eq 200 -and ($health.Content | ConvertFrom-Json).status -eq 'ok') '/api/health responde {"status":"ok"}'
  $healthDb = (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health?db=1').Content | ConvertFrom-Json
  Check ($healthDb.db -eq 'ok') '/api/health?db=1 llega a la base'

  $login = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/login'
  Check (-not $login.Headers.ContainsKey('Strict-Transport-Security')) 'Sin HSTS (modo local)'
  Check ($login.Headers.ContainsKey('Content-Security-Policy')) 'Con Content-Security-Policy'
  # Sin sesión, el panel lleva al login, que pide la cuenta del negocio en la nube.
  $panel = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/admin'
  Check ($panel.StatusCode -eq 200 -and $panel.Content -match "cuenta de $Nombre") 'Sin sesion, /admin lleva al login con la cuenta de Cuentanos'

  $services = @{ SobremesaEncuestasDB = 'NT AUTHORITY\NetworkService'; SobremesaEncuestasApp = 'NT AUTHORITY\LocalService' }
  foreach ($name in $services.Keys) {
    $service = Get-CimInstance Win32_Service -Filter "Name='$name'"
    Check ($null -ne $service -and $service.State -eq 'Running') "Servicio $name en ejecucion"
    Check ($service.StartMode -eq 'Auto') "Servicio $name con inicio automatico"
    Check ($service.StartName -eq $services[$name]) "Servicio $name corre como $($service.StartName)"
  }

  $values = Read-Env
  $pgListeners = @(Get-NetTCPConnection -State Listen -LocalPort ([int]$values['LOCAL_DB_PORT']))
  Check ($pgListeners.Count -ge 1 -and @($pgListeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -eq 0) "PostgreSQL escucha solo en 127.0.0.1:$($values['LOCAL_DB_PORT'])"
  Check ([int]$values['LOCAL_DB_PORT'] -ne 5432) 'PostgreSQL no usa el puerto estandar'
  Check ($values['APP_MODE'] -eq 'local') 'APP_MODE=local en el .env'
  Check ($values['AUTH_SECRET'].Length -ge 64) 'AUTH_SECRET aleatorio y largo'
  Check ($values['LOCAL_DB_PASSWORD'].Length -ge 32) 'Contrasena de base aleatoria'
  Check ($values['APP_URL'] -match '^http://\d+\.\d+\.\d+\.\d+:3000$') "APP_URL usa la IP de la PC ($($values['APP_URL']))"

  $rule = Get-NetFirewallRule -Name 'SobremesaEncuestas-HTTP'
  Check ($rule.Enabled -eq 'True' -and $rule.Direction -eq 'Inbound' -and $rule.Action -eq 'Allow') 'Regla de firewall de entrada activa'
  Check ([string]$rule.Profile -eq 'Private') "Regla de firewall solo para red privada ($($rule.Profile))"
  Check (($rule | Get-NetFirewallPortFilter).LocalPort -eq '3000') 'Regla de firewall en el puerto 3000'

  $task = Get-ScheduledTask -TaskName "$Nombre - Respaldo diario"
  Check ($task.Triggers[0].CimClass.CimClassName -eq 'MSFT_TaskDailyTrigger') 'Tarea programada diaria de respaldo'
  Check ($task.Principal.UserId -eq 'SYSTEM') 'La tarea de respaldo corre como SYSTEM'

  Check-OnlyAdmins (Join-Path $Data 'backups')
  Check-OnlyAdmins (Join-Path $Data 'listo.html')
  Check-OnlyAdmins (Join-Path $Data 'secretos')
  $envSids = Get-Sids (Join-Path $Data '.env')
  Check (@($envSids | Where-Object { ($AdminsAndSystem + 'S-1-5-19') -notcontains $_ }).Count -eq 0) ".env: Administradores, SYSTEM y la cuenta de la app ($($envSids -join ', '))"

  $listo = Get-Content (Join-Path $Data 'listo.json') -Raw | ConvertFrom-Json
  Check ($listo.version -eq $Version) 'La pagina Listo muestra la version'
  Check ($listo.tabletUrl -eq $values['APP_URL']) 'La pagina Listo muestra la direccion de las tablets'
  Check ((Get-Content (Join-Path $Data 'listo.html') -Raw) -match [regex]::Escape($Version)) 'listo.html trae la version'
  Check (Test-Path (Join-Path $Data 'energia-anterior.json')) 'Se guardo la configuracion de suspension anterior'
  Check-Launcher
}

try {
  Section '1. Instalacion nueva'
  Check (-not (Test-Path (Join-Path $Data 'pgdata\PG_VERSION'))) 'La maquina empieza sin datos'
  Invoke-Setup 'instalar'
  Check-Running $false
  Check ((Invoke-Sql 'select count(*) from users') -eq '0') 'Sin usuarios: no se corrio el seed'
  Check ([int](Invoke-Sql 'select count(*) from drizzle.__drizzle_migrations') -ge 3) 'Migraciones aplicadas'
  $listo = Get-Content (Join-Path $Data 'listo.json') -Raw | ConvertFrom-Json
  Check (-not $listo.inviteLink) 'Sin enlace de alta: las cadenas vienen de la nube'
  Check ((Invoke-Sql 'select count(*) from signup_invites') -eq '0') 'No se crearon invitaciones'
  Check-Inicio '^/login$'

  Section '2. Respaldo'
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $App 'tools\backup.ps1')
  Check ($LASTEXITCODE -eq 0) 'backup.ps1 termina bien'
  $dumps = @(Get-ChildItem (Join-Path $Data 'backups') -Filter 'encuestas-*.dump')
  Check ($dumps.Count -eq 1 -and $dumps[0].Length -gt 0) "Respaldo creado ($($dumps[0].Name))"
  # Rotacion: con 16 copias viejas de mentira deben quedar 14, y la real entre ellas.
  Start-Sleep -Seconds 2
  1..16 | ForEach-Object { Set-Content -Path (Join-Path $Data ("backups\encuestas-200001{0:d2}-000000.dump" -f $_)) -Value 'x' }
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $App 'tools\backup.ps1')
  $dumps = @(Get-ChildItem (Join-Path $Data 'backups') -Filter 'encuestas-*.dump')
  Check ($dumps.Count -eq 14) "Se conservan 14 respaldos (hay $($dumps.Count))"
  Check (@($dumps | Where-Object { $_.Length -gt 10 }).Count -eq 2) 'Los dos respaldos reales siguen ahi'

  Section '3. Herramientas'
  & (Join-Path $App 'node\node.exe') "--env-file=$Data\.env" (Join-Path $App 'tools\js\reset-admin-password.cjs') --list
  Check ($LASTEXITCODE -eq 0) 'reset-admin-password --list'
  # Con un administrador: la herramienta le cambia la contrasena y /inicio ya manda al login.
  Invoke-Sql "with o as (insert into organizations (name) values ('Prueba de humo') returning id) insert into users (organization_id, name, email, password_hash, role) select id, 'Prueba', 'humo@example.com', 'x', 'ADMIN' from o" | Out-Null
  $env:RESET_PASSWORD = 'Clave-de-prueba-123'
  & (Join-Path $App 'node\node.exe') "--env-file=$Data\.env" (Join-Path $App 'tools\js\reset-admin-password.cjs') 'humo@example.com'
  $resetCode = $LASTEXITCODE
  $env:RESET_PASSWORD = $null
  Check ($resetCode -eq 0) 'reset-admin-password cambia la contrasena de un administrador'
  Check ((Invoke-Sql "select password_hash from users where email = 'humo@example.com'") -like '$2*') 'La contrasena quedo guardada con bcrypt'
  Check-Inicio '^/login$'
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $App 'tools\actualizar-ip.ps1') -Yes
  Check ($LASTEXITCODE -eq 0) 'actualizar-ip.ps1 (sin cambio de IP)'

  Section '4. Actualizacion: instalar encima conserva la base y el .env'
  Invoke-Sql 'create table zz_prueba_humo (nota text); insert into zz_prueba_humo values (''sigo aqui'')' | Out-Null
  $envHash = (Get-FileHash (Join-Path $Data '.env')).Hash
  $invites = Invoke-Sql 'select count(*) from signup_invites'
  Invoke-Setup 'actualizar'
  Check-Running $true
  Check ((Get-FileHash (Join-Path $Data '.env')).Hash -eq $envHash) 'El .env no cambio'
  Check ((Invoke-Sql 'select nota from zz_prueba_humo') -eq 'sigo aqui') 'La base no se recreo: los datos siguen'
  Check ([int](Invoke-Sql 'select count(*) from signup_invites') -ge [int]$invites) 'Las invitaciones anteriores siguen'
  Check (@(Get-ChildItem (Join-Path $Data 'backups') -Filter 'antes-de-actualizar-*.dump').Count -eq 1) 'Respaldo de seguridad antes de actualizar'

  Section '4b. Actualizador automatico (tarea programada de madrugada)'
  $tareaUpd = Get-ScheduledTask -TaskName "$Nombre - Actualizaci$([char]0x00F3)n"
  $clases = @($tareaUpd.Triggers | ForEach-Object { $_.CimClass.CimClassName })
  Check ($clases -contains 'MSFT_TaskDailyTrigger') 'Tarea de actualizacion: diaria de madrugada'
  Check ($clases -contains 'MSFT_TaskBootTrigger') 'Tarea de actualizacion: al encender la PC'
  Check (-not $tareaUpd.Settings.StartWhenAvailable) 'Una madrugada perdida no corre a media manana'
  Check ($tareaUpd.Principal.UserId -eq 'SYSTEM') 'La tarea de actualizacion corre como SYSTEM'
  $feed = Join-Path $Logs 'feed'
  New-Item -ItemType Directory -Force -Path $feed | Out-Null
  $nombreSetup = "Cuentanos-Setup-$Version.exe"
  Copy-Item $Setup (Join-Path $feed $nombreSetup) -Force
  $shaSetup = (Get-FileHash $Setup -Algorithm SHA256).Hash
  $manifiesto = Join-Path $feed 'version.json'
  $actualizador = Join-Path $App 'tools\actualizador.ps1'
  $bitacoraUpd = Join-Path $Data 'logs\actualizador.log'
  function Invoke-Actualizador([string]$Ver, [string]$Sha) {
    [ordered]@{ version = $Ver; archivo = $nombreSetup; sha256 = $Sha } | ConvertTo-Json | Set-Content -Path $manifiesto -Encoding ASCII
    # Lo que imprime va a la consola: la funcion solo devuelve el codigo de salida.
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $actualizador -Manifiesto $manifiesto -Forzar | Out-Host
    return [int]$LASTEXITCODE
  }
  Check ((Invoke-Actualizador $Version $shaSetup) -eq 0) 'Misma version publicada: el actualizador termina bien'
  Check ((Get-Content $bitacoraUpd -Raw) -match 'Al d') 'Misma version: no instala nada'
  Check ((Invoke-Actualizador '99.0.0' ('0' * 64)) -eq 1) 'SHA-256 incorrecto: el actualizador se niega'
  Check ((Get-Content $bitacoraUpd -Raw) -match 'no coincide') 'SHA-256 incorrecto: queda en la bitacora'
  Check ((Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health').StatusCode -eq 200) 'Con SHA-256 incorrecto la app sigue arriba'

  # "Actualizar ahora" del panel: tarea de cada minuto + carpeta donde el panel deja la solicitud.
  $tareaYa = Get-ScheduledTask -TaskName "$Nombre - Actualizar ahora"
  Check ($tareaYa.Principal.UserId -eq 'SYSTEM') 'Tarea Actualizar ahora: corre como SYSTEM'
  Check ($tareaYa.Triggers[0].Repetition.Interval -eq 'PT1M') 'Tarea Actualizar ahora: revisa cada minuto'
  $pedidos = Join-Path $Data 'pedidos'
  $acl = (Get-Acl $pedidos).Access | Where-Object { $_.IdentityReference.Value -match 'LOCAL SERVICE' -and $_.FileSystemRights -match 'Modify' }
  Check ([bool]$acl) 'El panel (LocalService) puede dejar la solicitud en pedidos\'
  $xmlApp = Get-ChildItem -Path $App -Recurse -Filter 'SobremesaEncuestasApp.xml' -ErrorAction SilentlyContinue | Select-Object -First 1
  Check ($xmlApp -and ((Get-Content $xmlApp.FullName -Raw) -match 'UPDATE_REQUEST_FILE')) 'El servicio le dice al panel donde dejar la solicitud'
  # Mientras se prueba, que la tarea real no tome la solicitud (iria a GitHub).
  Disable-ScheduledTask -TaskName "$Nombre - Actualizar ahora" | Out-Null
  [ordered]@{ version = $Version; archivo = $nombreSetup; sha256 = $shaSetup } | ConvertTo-Json | Set-Content -Path $manifiesto -Encoding ASCII
  $antes = (Get-Item $bitacoraUpd).Length
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $actualizador -Manifiesto $manifiesto -SiSePidio | Out-Host
  Check ($LASTEXITCODE -eq 0 -and (Get-Item $bitacoraUpd).Length -eq $antes) 'Sin solicitud: la tarea de cada minuto no hace nada'
  $solicitud = Join-Path $pedidos 'actualizar-ahora.flag'
  Set-Content -Path $solicitud -Value 'prueba' -Encoding ASCII
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $actualizador -Manifiesto $manifiesto -SiSePidio | Out-Host
  Check ($LASTEXITCODE -eq 0 -and -not (Test-Path $solicitud)) 'Con solicitud: el actualizador corre y la quita'
  Check ((Get-Content $bitacoraUpd -Raw) -match 'Actualizar ahora') 'La solicitud queda en la bitacora'
  Enable-ScheduledTask -TaskName "$Nombre - Actualizar ahora" | Out-Null
  Check ((Invoke-Actualizador '99.0.0' $shaSetup) -eq 0) 'Version nueva: el actualizador instala en silencio'
  Check-Running $true
  Check ((Invoke-Sql 'select nota from zz_prueba_humo') -eq 'sigo aqui') 'La actualizacion automatica conserva los datos'
  $estadoUpd = Get-Content (Join-Path $Data 'actualizador-estado.json') -Raw | ConvertFrom-Json
  Check ($estadoUpd.resultado -eq 'ok' -and $estadoUpd.version -eq '99.0.0') 'El actualizador guarda su estado'
  Check (-not (Test-Path (Join-Path $Data "actualizaciones\$nombreSetup"))) 'El instalador descargado se borra'
  Check (@(Get-ChildItem (Join-Path $Data 'backups') -Filter 'antes-de-actualizar-*.dump').Count -ge 2) 'Respaldo antes de la actualizacion automatica'

  Section '5. Restaurar un respaldo (los comandos de docs/INSTALAR-PC.md)'
  $dump = Get-ChildItem (Join-Path $Data 'backups') -Filter 'antes-de-actualizar-*.dump' | Select-Object -First 1
  Invoke-Sql 'drop table zz_prueba_humo' | Out-Null
  $cfg = Read-Env
  Stop-Service SobremesaEncuestasApp
  $env:PGPASSWORD = $cfg['LOCAL_DB_PASSWORD']
  & (Join-Path $App 'pgsql\bin\pg_restore.exe') -h 127.0.0.1 -p $cfg['LOCAL_DB_PORT'] -U $cfg['LOCAL_DB_USER'] -d $cfg['LOCAL_DB_NAME'] --clean --if-exists --no-owner --exit-on-error $dump.FullName
  $restoreCode = $LASTEXITCODE
  $env:PGPASSWORD = $null
  Start-Service SobremesaEncuestasApp
  Check ($restoreCode -eq 0) 'pg_restore termina bien'
  Check ((Invoke-Sql 'select nota from zz_prueba_humo') -eq 'sigo aqui') 'El respaldo devolvio los datos borrados'
  $ok = $false
  for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
    try { $ok = ((Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health?db=1').StatusCode -eq 200) } catch { Start-Sleep -Seconds 2 }
  }
  Check $ok 'La app responde despues de restaurar'

  Section '6. Desinstalar conservando datos'
  Invoke-Uninstall
  Check (-not (Get-Service -Name 'SobremesaEncuestasApp', 'SobremesaEncuestasDB' -ErrorAction SilentlyContinue)) 'Servicios eliminados'
  Check (-not (Get-NetFirewallRule -Name 'SobremesaEncuestas-HTTP' -ErrorAction SilentlyContinue)) 'Regla de firewall eliminada'
  Check (-not (Get-ScheduledTask -TaskName "$Nombre - Respaldo diario" -ErrorAction SilentlyContinue)) 'Tarea de respaldo eliminada'
  Check (-not (Get-ScheduledTask -TaskName "$Nombre - Actualizaci$([char]0x00F3)n" -ErrorAction SilentlyContinue)) 'Tarea de actualizacion eliminada'
  Check (-not (Test-Path (Join-Path $Data 'energia-anterior.json'))) 'Suspension restaurada'
  Check ((Test-Path (Join-Path $Data 'pgdata\PG_VERSION')) -and (Test-Path (Join-Path $Data '.env'))) 'Los datos se conservaron'
  Check (-not (Test-Path (Join-Path $env:PUBLIC "Desktop/$Nombre.lnk"))) 'Acceso directo del Escritorio eliminado'
  Check (-not (Test-Path (Join-Path $App 'app\server.js'))) 'El programa se quito'

  Section '7. Reinstalar sobre los datos conservados'
  Invoke-Setup 'reinstalar'
  Check-Running $true
  Check ((Invoke-Sql 'select nota from zz_prueba_humo') -eq 'sigo aqui') 'La reinstalacion uso la base que ya existia'

  Section '8. Desinstalar borrando datos'
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $App 'tools\uninstall.ps1') -RemoveData
  Check ($LASTEXITCODE -eq 0) 'uninstall.ps1 -RemoveData termina bien'
  Check (-not (Test-Path $Data)) 'La carpeta de datos se borro'
  Invoke-Uninstall

  Write-Host "`nPrueba de humo completa."
} catch {
  Write-Host "`n$($_.Exception.Message)"
  Write-Host $_.ScriptStackTrace
  foreach ($file in @((Join-Path $Data 'logs\instalacion.log'), (Join-Path $Data 'logs\respaldo.log'))) {
    if (Test-Path $file) { Write-Host "`n--- $file"; Get-Content $file -Tail 60 }
  }
  Copy-Item (Join-Path $Data 'logs') (Join-Path $Logs 'datos') -Recurse -ErrorAction SilentlyContinue
  exit 1
}
