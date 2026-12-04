# Actualizador automático de la versión instalada en PC (docs/INSTALAR-PC.md, "Actualización
# automática"). Lo corre la tarea programada "Cuéntanos - Actualización" como SYSTEM, de madrugada
# (y al encender la PC si a esa hora estaba apagada).
#
# Qué hace:
#   1. Lee version.json del release público "pc-latest" de GitHub (lo publica el workflow
#      instalador-pc.yml después de pasar la prueba de humo).
#   2. Si esa versión es MÁS NUEVA que la instalada, descarga el Setup.exe, comprueba su SHA-256
#      contra el de version.json y lo corre en silencio. El Setup.exe es el mismo de siempre:
#      detiene los servicios, respalda la base, aplica solo las migraciones pendientes y arranca.
#   3. Si una versión falla dos veces, no la vuelve a intentar: espera a que salga otra.
#
# Para desactivarla en una PC: crea el archivo C:\ProgramData\SobremesaEncuestas\no-actualizar.flag
# (o borra la tarea). Bitácora: C:\ProgramData\SobremesaEncuestas\logs\actualizador.log
param(
  # Para pruebas: otra dirección (o un archivo local) de version.json.
  [string]$Manifiesto = 'https://github.com/RickCabrera/encuestas-restaurantes/releases/download/pc-latest/version.json',
  # Para pruebas: dónde están los Setup.exe (por omisión, junto a version.json).
  [string]$Origen = ''
)

. (Join-Path $PSScriptRoot 'common.ps1')
$ProgressPreference = 'SilentlyContinue'
$Bitacora = 'actualizador.log'
$EstadoFile = Join-Path $DataDir 'actualizador-estado.json'
$NoActualizar = Join-Path $DataDir 'no-actualizar.flag'
$Descargas = Join-Path $DataDir 'actualizaciones'
$Candado = Join-Path $DataDir 'actualizador.lock'

function Log([string]$Mensaje) { Write-Log $Mensaje $Bitacora }

function Leer-Estado {
  if (Test-Path $EstadoFile) {
    try { return (Get-Content $EstadoFile -Raw | ConvertFrom-Json) } catch { }
  }
  return [pscustomobject]@{ version = ''; fallos = 0 }
}

function Guardar-Estado([string]$Version, [int]$Fallos, [string]$Resultado) {
  $estado = [ordered]@{ version = $Version; fallos = $Fallos; resultado = $Resultado; fecha = (Get-Date -Format 's') }
  [System.IO.File]::WriteAllText($EstadoFile, ($estado | ConvertTo-Json), $Utf8NoBom)
}

function Es-Local([string]$Ruta) { return -not ($Ruta -match '^https?://') }

function Obtener([string]$Ruta, [string]$Destino = '') {
  if (Es-Local $Ruta) {
    if ($Destino) { Copy-Item -Path $Ruta -Destination $Destino -Force; return $null }
    return [System.IO.File]::ReadAllText($Ruta)
  }
  if ($Destino) {
    Invoke-WebRequest -UseBasicParsing -Uri $Ruta -OutFile $Destino -TimeoutSec 900 | Out-Null
    return $null
  }
  # A archivo y luego como texto: GitHub puede servir el .json como binario y en Windows
  # PowerShell 5.1 .Content llegaría como bytes.
  $tmp = [System.IO.Path]::GetTempFileName()
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $Ruta -OutFile $tmp -TimeoutSec 60 | Out-Null
    return [System.IO.File]::ReadAllText($tmp)
  } finally {
    Remove-Item -Path $tmp -Force -ErrorAction SilentlyContinue
  }
}

function Convertir-Version([string]$Texto) {
  $v = $null
  if ([version]::TryParse(($Texto -replace '^v', '').Trim(), [ref]$v)) { return $v }
  return $null
}

$candadoAbierto = $null
try {
  if (-not (Test-Admin)) { throw 'El actualizador necesita permisos de administrador (corre como SYSTEM en la tarea programada).' }
  if (Test-Path $NoActualizar) { Log "Actualización automática desactivada en esta PC ($NoActualizar)."; exit 0 }

  # Una sola corrida a la vez (la tarea y una ejecución a mano, por ejemplo).
  try { $candadoAbierto = [System.IO.File]::Open($Candado, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Log 'Ya hay otra actualización en curso.'; exit 0 }

  # Windows PowerShell 5.1 no usa TLS 1.2 por omisión y GitHub lo exige.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $instalada = Get-InstalledVersion
  $vInstalada = Convertir-Version $instalada
  $info = (Obtener $Manifiesto) | ConvertFrom-Json
  $vNueva = Convertir-Version ([string]$info.version)
  if (-not $vNueva) { throw "version.json no trae una versión válida: '$($info.version)'." }
  if ($vInstalada -and $vNueva -le $vInstalada) { Log "Al día: instalada $instalada, publicada $($info.version)."; exit 0 }

  $estado = Leer-Estado
  if ($estado.version -eq [string]$info.version -and [int]$estado.fallos -ge 2) {
    Log "La versión $($info.version) ya falló dos veces en esta PC: se espera a la siguiente. Revisa $Bitacora e instalacion.log."
    exit 0
  }

  # Solo se acepta un nombre de instalador nuestro, y siempre del mismo lugar que version.json.
  $archivo = [string]$info.archivo
  if ($archivo -notmatch '^Cuentanos-Setup-[0-9][0-9.]*\.exe$') { throw "Nombre de instalador inesperado en version.json: '$archivo'." }
  $sha = ([string]$info.sha256).Trim().ToUpperInvariant()
  if ($sha -notmatch '^[0-9A-F]{64}$') { throw 'version.json no trae un SHA-256 válido.' }
  $base = if ($Origen) { $Origen } elseif (Es-Local $Manifiesto) { Split-Path -Parent $Manifiesto } else { $Manifiesto.Substring(0, $Manifiesto.LastIndexOf('/')) }
  $fuente = if (Es-Local $base) { Join-Path $base $archivo } else { "$base/$archivo" }

  Log "Hay versión nueva: instalada $instalada, publicada $($info.version). Descargando $archivo..."
  if (-not (Test-Path $Descargas)) { New-Item -ItemType Directory -Force -Path $Descargas | Out-Null }
  Get-ChildItem -Path $Descargas -Filter '*.exe' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  $setup = Join-Path $Descargas $archivo
  Obtener $fuente $setup | Out-Null
  $hash = (Get-FileHash -Path $setup -Algorithm SHA256).Hash.ToUpperInvariant()
  if ($hash -ne $sha) {
    Remove-Item -Path $setup -Force -ErrorAction SilentlyContinue
    throw "El SHA-256 del instalador descargado no coincide (esperado $sha, llegó $hash). No se instaló nada."
  }

  # El lanzador abierto (SobremesaEncuestas.exe) impediría reemplazar su archivo. Es solo la ventana.
  Get-Process -Name 'SobremesaEncuestas' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

  Log "Instalando $($info.version) en silencio..."
  $logSetup = Join-Path $LogDir "setup-$($info.version).log"
  $p = Start-Process -FilePath $setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$logSetup`"") -Wait -PassThru
  Remove-Item -Path $setup -Force -ErrorAction SilentlyContinue
  $final = Get-InstalledVersion
  if ($p.ExitCode -ne 0) {
    # Que la mañana no empiece con el sistema detenido: se intenta levantar lo que haya.
    foreach ($servicio in @($DbService, $AppService)) { Start-Service -Name $servicio -ErrorAction SilentlyContinue }
    $fallos = if ($estado.version -eq [string]$info.version) { [int]$estado.fallos + 1 } else { 1 }
    Guardar-Estado ([string]$info.version) $fallos "El Setup.exe terminó con código $($p.ExitCode)"
    throw "El Setup.exe terminó con código $($p.ExitCode) (intento $fallos). Detalles: $logSetup e instalacion.log."
  }
  Guardar-Estado ([string]$info.version) 0 'ok'
  Log "Listo: ahora está instalada la versión $final."
  exit 0
} catch {
  Log "ERROR: $($_.Exception.Message)"
  exit 1
} finally {
  if ($candadoAbierto) { $candadoAbierto.Close(); Remove-Item -Path $Candado -Force -ErrorAction SilentlyContinue }
}
