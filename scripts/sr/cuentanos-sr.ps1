<#
  Cuéntanos · Conector de SoftRestaurant
  ======================================
  Lee SoftRestaurant (SOLO LECTURA, WITH (NOLOCK)) y manda a Cuéntanos las cuentas cobradas de
  las últimas horas y las mesas abiertas, para dar puntos según lo que consumió cada comensal.
  Nunca escribe, cambia ni borra nada en la base de SoftRestaurant.

  Instalar (PowerShell, en la PC donde está el SQL Server de SoftRestaurant):
      irm __CUENTANOS_URL__/sr | iex
  o doble clic en "Instalar-Cuentanos-SoftRestaurant.cmd". Pide el código de 6 dígitos que da
  Cuéntanos en Puntos → Premios y configuración → Conexión con SoftRestaurant.

  Otros usos:
      cuentanos-sr.ps1 -Probar        revisa la conexión y muestra lo que mandaría (no instala)
      cuentanos-sr.ps1 -Sincronizar   un envío (lo hace la tarea programada cada minuto)
      cuentanos-sr.ps1 -Estado        muestra la configuración y el último envío
      cuentanos-sr.ps1 -Desinstalar   quita la tarea y los archivos

  Compatible con Windows PowerShell 2.0 a 5.1 y PowerShell 7. Sin nada que instalar.
#>
[CmdletBinding()]
param(
    [string] $Codigo,
    [string] $Servidor,
    [string] $Base,
    [string] $UsuarioSql,
    [string] $PasswordSql,
    [string] $Url,
    [switch] $Sincronizar,
    [switch] $Probar,
    [switch] $Estado,
    [switch] $Desinstalar,
    [switch] $SinTarea
)

$ErrorActionPreference = 'Stop'
$VERSION = '1.1.0'
$URL_POR_DEFECTO = '__CUENTANOS_URL__'
$CARPETA = Join-Path $env:ProgramData 'CuentanosSR'
$ARCHIVO_CONFIG = Join-Path $CARPETA 'config.json'
$ARCHIVO_SCRIPT = Join-Path $CARPETA 'cuentanos-sr.ps1'
$ARCHIVO_LOG = Join-Path $CARPETA 'conector.log'
$TAREA = 'Cuentanos SoftRestaurant'
$LOGIN_LECTOR = 'cuentanos_lector'
# Horas de cuentas que se mandan en cada envío. Un comensal deja su celular y la cuenta se cobra
# después: 36 h cubren de sobra (los pendientes vencen a las 24 h) y aguantan un día sin internet.
$HORAS_VENTANA = 36

# Si se corre con "irm ... | iex" no hay archivo: se guarda el texto del script para poder
# relanzarlo como administrador y copiarlo a su carpeta.
$script:TextoScript = $null
$script:ErrorPartidas = $null
if ($MyInvocation.MyCommand.Path) {
    $script:TextoScript = [IO.File]::ReadAllText($MyInvocation.MyCommand.Path)
}
elseif ($MyInvocation.MyCommand.ScriptBlock) {
    $script:TextoScript = $MyInvocation.MyCommand.ScriptBlock.ToString()
}

# ───────────────────────── utilidades ─────────────────────────

function Escribir([string] $Texto, [string] $Color = 'Gray') {
    if ($Sincronizar) { return }
    Write-Host $Texto -ForegroundColor $Color
}

function Log([string] $Texto) {
    try {
        if (-not (Test-Path $CARPETA)) { return }
        if ((Test-Path $ARCHIVO_LOG) -and ((Get-Item $ARCHIVO_LOG).Length -gt 1MB)) {
            Move-Item $ARCHIVO_LOG ($ARCHIVO_LOG + '.1') -Force
        }
        $linea = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Texto
        [IO.File]::AppendAllText($ARCHIVO_LOG, $linea + [Environment]::NewLine, [Text.Encoding]::UTF8)
    }
    catch { }
}

function Es-Administrador {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Activar-Tls {
    # Windows PowerShell 5.1 y anteriores no usan TLS 1.2 por defecto; sin esto el HTTPS falla.
    try {
        $p = [Net.ServicePointManager]::SecurityProtocol
        [Net.ServicePointManager]::SecurityProtocol = $p -bor 3072 -bor 768 -bor 192
    }
    catch {
        throw 'Esta PC no puede usar TLS 1.2. Instala .NET Framework 4.8 (gratis, de Microsoft) y vuelve a correr el instalador.'
    }
    try { [Net.WebRequest]::DefaultWebProxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } catch { }
}

function Json-Texto($Valor) {
    if ($null -eq $Valor) { return 'null' }
    if ($Valor -is [bool]) { if ($Valor) { return 'true' } else { return 'false' } }
    if ($Valor -is [int] -or $Valor -is [long] -or $Valor -is [int16] -or $Valor -is [byte]) { return ([string]$Valor) }
    if ($Valor -is [decimal] -or $Valor -is [double] -or $Valor -is [single]) {
        return ([decimal]$Valor).ToString([Globalization.CultureInfo]::InvariantCulture)
    }
    if ($Valor -is [Collections.IDictionary]) {
        $partes = @()
        foreach ($k in $Valor.Keys) { $partes += ((Json-Texto ([string]$k)) + ':' + (Json-Texto $Valor[$k])) }
        return '{' + ($partes -join ',') + '}'
    }
    if ($Valor -is [Collections.IEnumerable] -and -not ($Valor -is [string])) {
        $partes = @()
        foreach ($x in $Valor) { $partes += (Json-Texto $x) }
        return '[' + ($partes -join ',') + ']'
    }
    $s = [string]$Valor
    $sb = New-Object Text.StringBuilder
    [void]$sb.Append('"')
    foreach ($c in $s.ToCharArray()) {
        switch ([int]$c) {
            34 { [void]$sb.Append('\"') }
            92 { [void]$sb.Append('\\') }
            8 { [void]$sb.Append('\b') }
            12 { [void]$sb.Append('\f') }
            10 { [void]$sb.Append('\n') }
            13 { [void]$sb.Append('\r') }
            9 { [void]$sb.Append('\t') }
            default {
                if ([int]$c -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$c)) } else { [void]$sb.Append($c) }
            }
        }
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

# Lee un campo de texto de un JSON plano (sin depender de ConvertFrom-Json, que no existe en 2.0).
function Json-Campo([string] $Json, [string] $Campo) {
    $m = [regex]::Match($Json, '"' + [regex]::Escape($Campo) + '"\s*:\s*("((?:[^"\\]|\\.)*)"|-?\d+(\.\d+)?|true|false|null)')
    if (-not $m.Success) { return $null }
    if ($m.Groups[2].Success) {
        return [regex]::Unescape($m.Groups[2].Value)
    }
    $v = $m.Groups[1].Value
    if ($v -eq 'null') { return $null }
    return $v
}

function Http-Post([string] $Direccion, [string] $Cuerpo, [string] $Llave) {
    $req = [Net.HttpWebRequest]::Create($Direccion)
    $req.Method = 'POST'
    $req.ContentType = 'application/json; charset=utf-8'
    $req.Accept = 'application/json'
    $req.UserAgent = "CuentanosSR/$VERSION"
    $req.Timeout = 30000
    $req.ReadWriteTimeout = 30000
    if ($Llave) { $req.Headers.Add('Authorization', "Bearer $Llave") }
    $bytes = [Text.Encoding]::UTF8.GetBytes($Cuerpo)
    $req.ContentLength = $bytes.Length
    $s = $req.GetRequestStream()
    $s.Write($bytes, 0, $bytes.Length)
    $s.Close()
    try {
        $res = $req.GetResponse()
        $codigo = [int]$res.StatusCode
    }
    catch [Net.WebException] {
        $res = $_.Exception.Response
        if ($null -eq $res) { throw ('Sin conexión con Cuéntanos: ' + $_.Exception.Message) }
        $codigo = [int]$res.StatusCode
    }
    $lector = New-Object IO.StreamReader($res.GetResponseStream(), [Text.Encoding]::UTF8)
    $texto = $lector.ReadToEnd()
    $lector.Close()
    $res.Close()
    return New-Object PSObject -Property @{ Codigo = $codigo; Texto = $texto }
}

# Contraseñas y llave cifradas con DPAPI del equipo: solo esta PC las puede leer.
function Proteger([string] $Texto) {
    if (-not $Texto) { return $null }
    Add-Type -AssemblyName System.Security
    $b = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($Texto), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    return [Convert]::ToBase64String($b)
}

function Desproteger([string] $Texto) {
    if (-not $Texto) { return $null }
    Add-Type -AssemblyName System.Security
    $b = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($Texto), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    return [Text.Encoding]::UTF8.GetString($b)
}

function Password-Aleatoria {
    $letras = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    $rng = New-Object Security.Cryptography.RNGCryptoServiceProvider
    $b = New-Object byte[] 28
    $rng.GetBytes($b)
    $s = ''
    foreach ($x in $b) { $s += $letras[$x % $letras.Length] }
    # Cumple la política de Windows: minúscula, mayúscula, número y símbolo.
    return 'Cq9#' + $s
}

# ───────────────────────── SQL Server ─────────────────────────

function Cadena([string] $Srv, [string] $Bd, [string] $Usr, [string] $Pwd) {
    $b = New-Object Data.SqlClient.SqlConnectionStringBuilder
    $b['Data Source'] = $Srv
    if ($Bd) { $b['Initial Catalog'] = $Bd }
    if ($Usr) { $b['User ID'] = $Usr; $b['Password'] = $Pwd } else { $b['Integrated Security'] = $true }
    $b['Connect Timeout'] = 8
    $b['Application Name'] = 'Cuentanos SR (solo lectura)'
    $b['Pooling'] = $false
    return $b.ConnectionString
}

function Sql-Consulta([string] $CadenaConexion, [string] $Consulta, [hashtable] $Parametros = @{}, [int] $Timeout = 15) {
    $cn = New-Object Data.SqlClient.SqlConnection($CadenaConexion)
    $cn.Open()
    try {
        $cmd = $cn.CreateCommand()
        $cmd.CommandText = $Consulta
        $cmd.CommandTimeout = $Timeout
        foreach ($k in $Parametros.Keys) { [void]$cmd.Parameters.AddWithValue($k, $Parametros[$k]) }
        $tabla = New-Object Data.DataTable
        $lector = $cmd.ExecuteReader()
        $tabla.Load($lector)
        $lector.Close()
        return , $tabla
    }
    finally { $cn.Close() }
}

function Sql-Valor([string] $CadenaConexion, [string] $Consulta) {
    $t = Sql-Consulta $CadenaConexion $Consulta
    if ($t.Rows.Count -eq 0) { return $null }
    $v = $t.Rows[0][0]
    if ($v -is [DBNull]) { return $null }
    return $v
}

function Probar-Conexion([string] $Srv, [string] $Usr, [string] $Pwd) {
    try {
        [void](Sql-Valor (Cadena $Srv 'master' $Usr $Pwd) 'SELECT 1')
        return $true
    }
    catch { return $false }
}

# Servidores donde puede estar la base de SoftRestaurant: el que se indicó, el del agente de Yo
# Controlo, las instancias de esta PC (NATIONALSOFT primero) y el servidor predeterminado.
function Servidores-Candidatos {
    $lista = New-Object Collections.ArrayList
    if ($Servidor) { [void]$lista.Add($Servidor) }
    foreach ($s in @(Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'MSSQLSERVER' -or $_.Name -like 'MSSQL$*' })) {
        if ($s.Status -ne 'Running') {
            Escribir ("  El SQL Server '" + $s.Name + "' está detenido; se intenta arrancarlo...") 'Yellow'
            try { Start-Service $s.Name -ErrorAction Stop } catch { }
        }
        if ($s.Name -eq 'MSSQLSERVER') { $n = '.' } else { $n = '.\' + $s.Name.Substring(6) }
        if ($n -like '*NATIONALSOFT*') { $lista.Insert(0, $n) } else { [void]$lista.Add($n) }
    }
    foreach ($n in @('.\NATIONALSOFT', '.\SQLEXPRESS', '.')) { [void]$lista.Add($n) }
    $vistos = @{}
    $salida = @()
    foreach ($n in $lista) { if (-not $vistos.ContainsKey($n.ToUpper())) { $vistos[$n.ToUpper()] = 1; $salida += $n } }
    return $salida
}

# Credenciales para entrar, de la más segura a la menos: el lector de solo lectura que ya creó Yo
# Controlo, la que se indicó, Windows (el usuario que instala) y, al final, "sa" con la contraseña
# de fábrica de SoftRestaurant. Nada de esto se guarda salvo el acceso que se usará al final.
# OJO: cada contraseña equivocada de sa cuenta para el bloqueo de cuentas de Windows; si sa se
# bloquea, SoftRestaurant no abre. Por eso: UNA sola contraseña de fábrica, en UN solo servidor.
function Accesos-Candidatos {
    $lista = @()
    $yc = Leer-YoControlo
    if ($yc) { $lista += New-Object PSObject -Property @{ Nombre = 'lector de Yo Controlo'; Usuario = $yc.Usuario; Password = $yc.Password; SoloLectura = $true; Servidor = $yc.Servidor; Base = $yc.Base; UnSoloServidor = $false } }
    if ($UsuarioSql) { $lista += New-Object PSObject -Property @{ Nombre = "usuario $UsuarioSql"; Usuario = $UsuarioSql; Password = $PasswordSql; SoloLectura = $false; Servidor = $null; Base = $null; UnSoloServidor = $true } }
    $lista += New-Object PSObject -Property @{ Nombre = 'Windows'; Usuario = $null; Password = $null; SoloLectura = $false; Servidor = $null; Base = $null; UnSoloServidor = $false }
    if (-not $UsuarioSql) {
        $lista += New-Object PSObject -Property @{ Nombre = 'sa (contraseña de fábrica)'; Usuario = 'sa'; Password = 'National09'; SoloLectura = $false; Servidor = $null; Base = $null; UnSoloServidor = $true }
    }
    return $lista
}

# ¿Responde ese servidor? Solo abre el puerto/la tubería: un login inexistente no cuenta para
# bloquear a nadie. Así los intentos con usuario y contraseña van solo a un servidor que existe.
function Servidor-Responde([string] $Srv) {
    try {
        [void](Sql-Valor (Cadena $Srv 'master' '__cuentanos_ping__' 'x') 'SELECT 1')
        return $true
    }
    catch {
        # 18456 = el servidor contestó (rechazó el login): sí existe.
        $e = $_.Exception
        while ($e) { if ($e -is [Data.SqlClient.SqlException] -and $e.Number -eq 18456) { return $true }; $e = $e.InnerException }
        return $false
    }
}

function Leer-YoControlo {
    foreach ($ruta in @((Join-Path $env:ProgramFiles 'ArkonAgente\config.json'), (Join-Path ${env:ProgramFiles(x86)} 'ArkonAgente\config.json'))) {
        if (-not $ruta -or -not (Test-Path $ruta)) { continue }
        try {
            $json = [IO.File]::ReadAllText($ruta)
            $cadena = $null
            foreach ($campo in @('cadenaConexion', 'connectionString', 'CadenaConexion', 'ConnectionString', 'sqlServer')) {
                $cadena = Json-Campo $json $campo
                if ($cadena) { break }
            }
            if (-not $cadena) { continue }
            $b = New-Object Data.SqlClient.SqlConnectionStringBuilder($cadena)
            if (-not $b['User ID']) { continue }
            return New-Object PSObject -Property @{ Servidor = $b['Data Source']; Base = $b['Initial Catalog']; Usuario = $b['User ID']; Password = $b['Password'] }
        }
        catch { }
    }
    return $null
}

# Bases de ese servidor que tienen las tablas de SoftRestaurant, con su última actividad.
function Bases-SoftRestaurant([string] $Srv, $Acceso) {
    $cs = Cadena $Srv 'master' $Acceso.Usuario $Acceso.Password
    $nombres = Sql-Consulta $cs 'SELECT name FROM sys.databases WITH (NOLOCK) WHERE database_id > 4 AND state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY name'
    $bases = @()
    foreach ($fila in $nombres.Rows) {
        $n = [string]$fila[0]
        if ($Base -and $n -ne $Base) { continue }
        try {
            $csb = Cadena $Srv $n $Acceso.Usuario $Acceso.Password
            $tiene = Sql-Valor $csb "SELECT CASE WHEN OBJECT_ID(N'dbo.tempcheques') IS NOT NULL AND OBJECT_ID(N'dbo.cheques') IS NOT NULL AND OBJECT_ID(N'dbo.tempchequespagos') IS NOT NULL THEN 1 ELSE 0 END"
            if ([int]$tiene -ne 1) { continue }
            $ultima = Sql-Valor $csb 'SELECT MAX(f) FROM (SELECT MAX(fecha) AS f FROM dbo.tempcheques WITH (NOLOCK) UNION ALL SELECT MAX(fecha) FROM dbo.cheques WITH (NOLOCK)) x'
            $bases += New-Object PSObject -Property @{ Nombre = $n; Ultima = $ultima }
        }
        catch { }
    }
    return $bases
}

function Version-SR([string] $CadenaConexion) {
    try {
        $tiene = Sql-Valor $CadenaConexion "SELECT COL_LENGTH(N'dbo.parametros2', N'versiondb')"
        if ($tiene) { return [string](Sql-Valor $CadenaConexion 'SELECT TOP (1) CAST(versiondb AS nvarchar(40)) FROM dbo.parametros2 WITH (NOLOCK)') }
    }
    catch { }
    return $null
}

# Crea (o reusa) el usuario de SOLO LECTURA del conector. Es lo único que toca el SQL Server: un
# login y su usuario con db_datareader. No cambia ninguna tabla de SoftRestaurant.
function Crear-Lector([string] $Srv, [string] $Bd, $Admin) {
    $cs = Cadena $Srv 'master' $Admin.Usuario $Admin.Password
    $soloWindows = [int](Sql-Valor $cs "SELECT CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int)")
    $puede = [int](Sql-Valor $cs ("SELECT CAST(ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN'), 0) AS int) * CAST(ISNULL(HAS_PERMS_BY_NAME(N'" + $Bd.Replace("'", "''") + "', 'DATABASE', 'ALTER ANY USER'), 0) AS int)"))
    if ($puede -ne 1) { return $null }
    $bdq = '[' + $Bd.Replace(']', ']]') + ']'
    if ($soloWindows -eq 1) {
        # Servidor solo con usuarios de Windows: la tarea corre como SYSTEM y entra con su cuenta.
        $sql = @"
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'NT AUTHORITY\SYSTEM') CREATE LOGIN [NT AUTHORITY\SYSTEM] FROM WINDOWS;
USE $bdq;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'NT AUTHORITY\SYSTEM') CREATE USER [NT AUTHORITY\SYSTEM] FOR LOGIN [NT AUTHORITY\SYSTEM];
IF IS_ROLEMEMBER(N'db_datareader', N'NT AUTHORITY\SYSTEM') = 0 EXEC sp_addrolemember N'db_datareader', N'NT AUTHORITY\SYSTEM';
"@
        [void](Sql-Consulta $cs $sql @{} 30)
        return New-Object PSObject -Property @{ Usuario = $null; Password = $null; Modo = 'windows-system' }
    }
    $pwd = Password-Aleatoria
    $sql = @"
IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'$LOGIN_LECTOR')
    ALTER LOGIN [$LOGIN_LECTOR] WITH PASSWORD = N'$pwd', CHECK_POLICY = OFF;
ELSE
    CREATE LOGIN [$LOGIN_LECTOR] WITH PASSWORD = N'$pwd', DEFAULT_DATABASE = $bdq, CHECK_POLICY = OFF, CHECK_EXPIRATION = OFF;
USE $bdq;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'$LOGIN_LECTOR') CREATE USER [$LOGIN_LECTOR] FOR LOGIN [$LOGIN_LECTOR];
ELSE ALTER USER [$LOGIN_LECTOR] WITH LOGIN = [$LOGIN_LECTOR];
IF IS_ROLEMEMBER(N'db_datareader', N'$LOGIN_LECTOR') = 0 EXEC sp_addrolemember N'db_datareader', N'$LOGIN_LECTOR';
DENY INSERT, UPDATE, DELETE, ALTER, EXECUTE TO [$LOGIN_LECTOR];
"@
    [void](Sql-Consulta $cs $sql @{} 30)
    return New-Object PSObject -Property @{ Usuario = $LOGIN_LECTOR; Password = $pwd; Modo = 'lector' }
}

# ───────────────────────── lectura de SoftRestaurant ─────────────────────────

# Columnas de una tabla (las versiones de SoftRestaurant no traen todas las mismas).
function Columnas([string] $cs, [string] $Tabla) {
    $t = Sql-Consulta $cs "SELECT LOWER(name) FROM sys.columns WITH (NOLOCK) WHERE object_id = OBJECT_ID(N'dbo.$Tabla')"
    $h = @{}
    foreach ($f in $t.Rows) { $h[[string]$f[0]] = 1 }
    return $h
}

function Col($Cols, [string] $Alias, [string] $Nombre, [string] $Tipo = 'nvarchar(60)') {
    if ($Cols.ContainsKey($Nombre)) { return "$Alias.$Nombre" }
    return "CAST(NULL AS $Tipo)"
}

function Fecha-Iso($v) {
    if ($null -eq $v -or $v -is [DBNull]) { return $null }
    # SoftRestaurant guarda hora local de la PC; se manda con su diferencia con UTC.
    return (New-Object DateTimeOffset([datetime]$v)).ToString('yyyy-MM-ddTHH:mm:sszzz')
}

function Dinero($v) {
    if ($null -eq $v -or $v -is [DBNull]) { return [decimal]0 }
    return [decimal]::Round([decimal]$v, 2)
}

function Texto($v) {
    if ($null -eq $v -or $v -is [DBNull]) { return $null }
    $s = ([string]$v).Trim()
    if ($s -eq '') { return $null }
    return $s
}

function Leer-Datos([string] $cs) {
    $ct = Columnas $cs 'tempcheques'
    $cc = Columnas $cs 'cheques'
    $desde = (Get-Date).AddHours(-$HORAS_VENTANA)
    $selT = "SELECT 'T' AS origen, t.folio, " + (Col $ct 't' 'numcheque' 'bigint') + ' AS numcheque, ' + (Col $ct 't' 'seriefolio') + ' AS serie, t.fecha, ' +
        (Col $ct 't' 'cierre' 'datetime') + ' AS cierre, ' + (Col $ct 't' 'mesa' 'nvarchar(100)') + ' AS mesa, ' + (Col $ct 't' 'nopersonas' 'int') + ' AS nopersonas, ' +
        (Col $ct 't' 'propina' 'money') + ' AS propina, t.total, ' + (Col $ct 't' 'cancelado' 'bit') + ' AS cancelado FROM dbo.tempcheques AS t WITH (NOLOCK) WHERE ISNULL(t.pagado, 0) = 1 OR ISNULL(' + (Col $ct 't' 'cancelado' 'bit') + ', 0) = 1'
    $selC = "SELECT 'C', c.folio, " + (Col $cc 'c' 'numcheque' 'bigint') + ', ' + (Col $cc 'c' 'seriefolio') + ', c.fecha, ' + (Col $cc 'c' 'cierre' 'datetime') + ', ' +
        (Col $cc 'c' 'mesa' 'nvarchar(100)') + ', ' + (Col $cc 'c' 'nopersonas' 'int') + ', ' + (Col $cc 'c' 'propina' 'money') + ', c.total, ' + (Col $cc 'c' 'cancelado' 'bit') +
        ' FROM dbo.cheques AS c WITH (NOLOCK) WHERE c.fecha >= @desde OR ' + (Col $cc 'c' 'cierre' 'datetime') + ' >= @desde'
    $cuentas = Sql-Consulta $cs ($selT + ' UNION ALL ' + $selC) @{ '@desde' = $desde } 20

    $pagos = Sql-Consulta $cs (@"
SELECT 'T' AS origen, x.folio, ISNULL(f.descripcion, CAST(x.idformadepago AS nvarchar(20))) AS forma, x.importe
FROM dbo.tempchequespagos AS x WITH (NOLOCK)
LEFT JOIN dbo.formasdepago AS f WITH (NOLOCK) ON f.idformadepago = x.idformadepago
UNION ALL
SELECT 'C', x.folio, ISNULL(f.descripcion, CAST(x.idformadepago AS nvarchar(20))), x.importe
FROM dbo.chequespagos AS x WITH (NOLOCK)
INNER JOIN dbo.cheques AS c WITH (NOLOCK) ON c.folio = x.folio
LEFT JOIN dbo.formasdepago AS f WITH (NOLOCK) ON f.idformadepago = x.idformadepago
WHERE c.fecha >= @desde
"@) @{ '@desde' = $desde } 20
    $porFolio = @{}
    foreach ($p in $pagos.Rows) {
        $k = [string]$p['origen'] + [string]$p['folio']
        if (-not $porFolio.ContainsKey($k)) { $porFolio[$k] = New-Object Collections.ArrayList }
        [void]$porFolio[$k].Add(@{ forma = (Texto $p['forma']); monto = (Dinero $p['importe']) })
    }

    # Productos de cada cuenta (para contar personas por producto, p. ej. buffets, y ver cortesías).
    # Si la versión de SoftRestaurant no tiene estas tablas, se manda la cuenta sin productos.
    $partidasPorFolio = @{}
    try {
        $cd = Columnas $cs 'cheqdet'
        $ctd = Columnas $cs 'tempcheqdet'
        if ($cd.Count -gt 0 -and $ctd.Count -gt 0) {
            $selPT = "SELECT 'T' AS origen, d.foliodet AS folio, d.idproducto, p.descripcion, d.cantidad, d.precio, " + (Col $ctd 'd' 'descuento' 'numeric(6,2)') + ' AS descuento, ' +
                (Col $ctd 'd' 'modificador' 'bit') + ' AS modificador FROM dbo.tempcheqdet AS d WITH (NOLOCK) INNER JOIN dbo.tempcheques AS t WITH (NOLOCK) ON t.folio = d.foliodet ' +
                'LEFT JOIN dbo.productos AS p WITH (NOLOCK) ON p.idproducto = RTRIM(d.idproducto) WHERE ISNULL(t.pagado, 0) = 1 OR ISNULL(' + (Col $ct 't' 'cancelado' 'bit') + ', 0) = 1'
            $selPC = "SELECT 'C', d.foliodet, d.idproducto, p.descripcion, d.cantidad, d.precio, " + (Col $cd 'd' 'descuento' 'numeric(6,2)') + ', ' + (Col $cd 'd' 'modificador' 'bit') +
                ' FROM dbo.cheqdet AS d WITH (NOLOCK) INNER JOIN dbo.cheques AS c WITH (NOLOCK) ON c.folio = d.foliodet LEFT JOIN dbo.productos AS p WITH (NOLOCK) ON p.idproducto = RTRIM(d.idproducto) ' +
                'WHERE c.fecha >= @desde OR ' + (Col $cc 'c' 'cierre' 'datetime') + ' >= @desde'
            $partidas = Sql-Consulta $cs ($selPT + ' UNION ALL ' + $selPC) @{ '@desde' = $desde } 20
            foreach ($d in $partidas.Rows) {
                $mod = $d['modificador']
                if ($mod -isnot [DBNull] -and $null -ne $mod -and [bool]$mod) { continue }
                $k = [string]$d['origen'] + [string]$d['folio']
                if (-not $partidasPorFolio.ContainsKey($k)) { $partidasPorFolio[$k] = New-Object Collections.ArrayList }
                if ($partidasPorFolio[$k].Count -ge 200) { continue }
                $cant = $(if ($d['cantidad'] -is [DBNull]) { [decimal]0 } else { [decimal]$d['cantidad'] })
                $precio = $(if ($d['precio'] -is [DBNull]) { [decimal]0 } else { [decimal]$d['precio'] })
                $desc = $(if ($d['descuento'] -is [DBNull] -or $null -eq $d['descuento']) { [decimal]0 } else { [decimal]$d['descuento'] })
                $nombre = Texto $d['descripcion']
                if (-not $nombre) { $nombre = Texto $d['idproducto'] }
                [void]$partidasPorFolio[$k].Add(@{
                        clave    = (Texto $d['idproducto'])
                        nombre   = $nombre
                        cantidad = [decimal]::Round($cant, 3)
                        importe  = [decimal]::Round($cant * $precio * (1 - $desc / 100), 2)
                    })
            }
        }
    }
    catch { $script:ErrorPartidas = $_.Exception.Message }

    $lista = New-Object Collections.ArrayList
    $llaves = @{}
    foreach ($c in $cuentas.Rows) {
        $num = $c['numcheque']
        $serie = Texto $c['serie']
        $origen = [string]$c['origen']
        $folioInterno = [string]$c['folio']
        if ($num -isnot [DBNull] -and $null -ne $num -and [long]$num -gt 0) {
            $folio = [string][long]$num
            if ($serie) { $llave = "$serie-$folio" } else { $llave = $folio }
        }
        else {
            $folio = $origen + $folioInterno
            $llave = $folio
        }
        # Antes del corte la cuenta está en tempcheques y después en cheques: misma llave, gana cheques.
        if ($llaves.ContainsKey($llave) -and $origen -eq 'T') { continue }
        $pagosCuenta = $porFolio[$origen + $folioInterno]
        if ($null -eq $pagosCuenta) { $pagosCuenta = @() }
        $cancel = $c['cancelado']
        $item = @{
            key        = $llave
            folio      = $folio
            mesa       = (Texto $c['mesa'])
            abiertoAt  = (Fecha-Iso $c['fecha'])
            cerradoAt  = (Fecha-Iso $c['cierre'])
            comensales = $(if ($c['nopersonas'] -is [DBNull]) { $null } else { [int]$c['nopersonas'] })
            total      = (Dinero $c['total'])
            propina    = (Dinero $c['propina'])
            cancelado  = ($cancel -isnot [DBNull] -and $null -ne $cancel -and [bool]$cancel)
            pagos      = $pagosCuenta
            partidas   = $(if ($partidasPorFolio.ContainsKey($origen + $folioInterno)) { $partidasPorFolio[$origen + $folioInterno] } else { @() })
        }
        if (-not $item.cerradoAt) { $item.cerradoAt = $item.abiertoAt }
        if ($llaves.ContainsKey($llave)) { $lista[$llaves[$llave]] = $item } else { $llaves[$llave] = $lista.Add($item) }
    }

    $abiertas = Sql-Consulta $cs ('SELECT ' + (Col $ct 't' 'mesa' 'nvarchar(100)') + ' AS mesa, ' + (Col $ct 't' 'numcheque' 'bigint') + ' AS numcheque, t.fecha, t.total FROM dbo.tempcheques AS t WITH (NOLOCK) WHERE ISNULL(t.pagado, 0) = 0 AND ISNULL(' + (Col $ct 't' 'cancelado' 'bit') + ', 0) = 0') @{} 15
    $mesas = New-Object Collections.ArrayList
    foreach ($a in $abiertas.Rows) {
        $n = $a['numcheque']
        [void]$mesas.Add(@{
                mesa      = (Texto $a['mesa'])
                folio     = $(if ($n -is [DBNull] -or $null -eq $n -or [long]$n -le 0) { $null } else { [string][long]$n })
                abiertoAt = (Fecha-Iso $a['fecha'])
                total     = (Dinero $a['total'])
            })
    }
    return New-Object PSObject -Property @{ Cuentas = $lista; Abiertas = $mesas }
}

# ───────────────────────── configuración ─────────────────────────

function Leer-Config {
    if (-not (Test-Path $ARCHIVO_CONFIG)) { return $null }
    $j = [IO.File]::ReadAllText($ARCHIVO_CONFIG)
    return New-Object PSObject -Property @{
        Url      = Json-Campo $j 'url'
        Servidor = Json-Campo $j 'servidor'
        Base     = Json-Campo $j 'base'
        Usuario  = Json-Campo $j 'usuario'
        Password = Desproteger (Json-Campo $j 'password')
        Llave    = Desproteger (Json-Campo $j 'llave')
        Modo     = Json-Campo $j 'modo'
        Sucursal = Json-Campo $j 'sucursal'
    }
}

function Guardar-Config($c) {
    if (-not (Test-Path $CARPETA)) { [void](New-Item -ItemType Directory -Path $CARPETA -Force) }
    # Solo administradores y SYSTEM leen la carpeta.
    try {
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($quien in @('S-1-5-32-544', 'S-1-5-18')) {
            $sid = New-Object Security.Principal.SecurityIdentifier($quien)
            $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
        }
        Set-Acl -Path $CARPETA -AclObject $acl
    }
    catch { }
    $json = Json-Texto (@{
            url      = $c.Url
            servidor = $c.Servidor
            base     = $c.Base
            usuario  = $c.Usuario
            password = (Proteger $c.Password)
            llave    = (Proteger $c.Llave)
            modo     = $c.Modo
            sucursal = $c.Sucursal
            version  = $VERSION
        })
    [IO.File]::WriteAllText($ARCHIVO_CONFIG, $json, (New-Object Text.UTF8Encoding($false)))
}

# ───────────────────────── envío ─────────────────────────

function Enviar($Config, [switch] $SoloMostrar) {
    $cs = Cadena $Config.Servidor $Config.Base $Config.Usuario $Config.Password
    $datos = Leer-Datos $cs
    $cuerpo = Json-Texto (@{
            agent      = @{
                version   = $VERSION
                srVersion = (Version-SR $cs)
                server    = $Config.Servidor
                database  = $Config.Base
                host      = $env:COMPUTERNAME
                auth      = $Config.Modo
                error     = $script:ErrorPartidas
            }
            capturedAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
            checks     = $datos.Cuentas
            open       = $datos.Abiertas
        })
    if ($SoloMostrar) { return New-Object PSObject -Property @{ Cuentas = $datos.Cuentas.Count; Abiertas = $datos.Abiertas.Count; Json = $cuerpo } }
    $r = Http-Post ($Config.Url.TrimEnd('/') + '/api/pos/sr/sync') $cuerpo $Config.Llave
    if ($r.Codigo -ne 200) {
        $err = Json-Campo $r.Texto 'error'
        if (-not $err) { $err = "Cuéntanos respondió $($r.Codigo)" }
        throw $err
    }
    return New-Object PSObject -Property @{ Cuentas = $datos.Cuentas.Count; Abiertas = $datos.Abiertas.Count; Sucursal = (Json-Campo $r.Texto 'restaurant'); Respuesta = $r.Texto }
}

# El conector se actualiza solo: Cuéntanos contesta cada envío con la versión vigente y la huella
# (SHA-256) del script; si es más nueva, se baja, se comprueba la huella y reemplaza a este archivo.
# La tarea programada usa el archivo nuevo desde el siguiente minuto.
function Actualizar-Si-Hay($Config, [string] $Respuesta) {
    $nueva = Json-Campo $Respuesta 'agentVersion'
    $huella = Json-Campo $Respuesta 'agentSha256'
    if (-not $nueva -or -not $huella) { return }
    try { if ([version]$nueva -le [version]$VERSION) { return } } catch { return }
    $req = [Net.HttpWebRequest]::Create($Config.Url.TrimEnd('/') + '/sr/cuentanos-sr.ps1')
    $req.UserAgent = "CuentanosSR/$VERSION"
    $req.Timeout = 30000
    $res = $req.GetResponse()
    $ms = New-Object IO.MemoryStream
    $st = $res.GetResponseStream()
    $buf = New-Object byte[] 65536
    while (($n = $st.Read($buf, 0, $buf.Length)) -gt 0) { $ms.Write($buf, 0, $n) }
    $st.Close(); $res.Close()
    $bytes = $ms.ToArray()
    $sha = [Security.Cryptography.SHA256]::Create()
    $hex = (($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) -join '')
    if ($hex -ne $huella.ToLower()) { throw "La actualización $nueva no coincide con su huella; se queda la $VERSION." }
    $tmp = $ARCHIVO_SCRIPT + '.nuevo'
    [IO.File]::WriteAllBytes($tmp, $bytes)
    Copy-Item $tmp $ARCHIVO_SCRIPT -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Log ("Actualizado de $VERSION a $nueva")
}

function Sincronizar-Una {
    # Una sola sincronización a la vez (la tarea corre cada minuto).
    $mutex = New-Object Threading.Mutex($false, 'Global\CuentanosSR')
    if (-not $mutex.WaitOne(0)) { return }
    try {
        Activar-Tls
        $c = Leer-Config
        if (-not $c) { Log 'Sin configuración: vuelve a instalar.'; return }
        $r = Enviar $c
        Log ("OK: " + $r.Cuentas + ' cuentas, ' + $r.Abiertas + ' mesas abiertas')
        try { Actualizar-Si-Hay $c $r.Respuesta } catch { Log ('No se pudo actualizar: ' + $_.Exception.Message) }
    }
    catch { Log ('ERROR: ' + $_.Exception.Message) }
    finally { $mutex.ReleaseMutex() }
}

# ───────────────────────── instalación ─────────────────────────

function Instalar-Tarea {
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $accion = "`"$ps`" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ARCHIVO_SCRIPT`" -Sincronizar"
    $salida = & schtasks.exe /Create /TN $TAREA /TR $accion /SC MINUTE /MO 1 /RU SYSTEM /RL HIGHEST /F 2>&1
    if ($LASTEXITCODE -ne 0) { throw ('No se pudo crear la tarea programada: ' + ($salida -join ' ')) }
    # Que también arranque al prender la PC aunque nadie inicie sesión (la de cada minuto ya lo cubre).
    [void](& schtasks.exe /Run /TN $TAREA 2>&1)
}

function Desinstalar-Todo {
    [void](& schtasks.exe /Delete /TN $TAREA /F 2>&1)
    if (Test-Path $CARPETA) { Remove-Item $CARPETA -Recurse -Force -ErrorAction SilentlyContinue }
    Escribir 'Listo: se quitó el conector de SoftRestaurant de esta PC.' 'Green'
    Escribir "  (El usuario de solo lectura '$LOGIN_LECTOR' del SQL Server se queda; no hace nada por sí solo.)" 'DarkGray'
}

function Elegir-Conexion {
    $accesos = Accesos-Candidatos
    $servidores = @(Servidores-Candidatos | Where-Object { Servidor-Responde $_ })
    if ($servidores.Count -eq 0) { $servidores = @(Servidores-Candidatos) }
    $encontrados = @()
    foreach ($a in $accesos) {
        $srvs = $servidores
        if ($a.Servidor) { $srvs = @($a.Servidor) + $servidores }
        if ($a.UnSoloServidor) { $srvs = @($srvs | Select-Object -First 1) }
        foreach ($s in $srvs) {
            if (-not (Probar-Conexion $s $a.Usuario $a.Password)) { continue }
            $bases = @(Bases-SoftRestaurant $s $a)
            if ($a.Base) { $bases = @($bases | Where-Object { $_.Nombre -eq $a.Base }) + @($bases | Where-Object { $_.Nombre -ne $a.Base }) }
            foreach ($b in $bases) { $encontrados += New-Object PSObject -Property @{ Servidor = $s; Base = $b.Nombre; Ultima = $b.Ultima; Acceso = $a } }
            if ($encontrados.Count -gt 0) { break }
        }
        if ($encontrados.Count -gt 0) { break }
    }
    if ($encontrados.Count -eq 0) { return $null }
    # Varias bases (versiones viejas, pruebas): la que tuvo cuentas más recientes.
    return ($encontrados | Sort-Object { if ($_.Ultima -is [DBNull] -or $null -eq $_.Ultima) { [datetime]::MinValue } else { [datetime]$_.Ultima } } -Descending | Select-Object -First 1)
}

function Instalar {
    Escribir ''
    Escribir '  CUÉNTANOS · Conector de SoftRestaurant' 'Cyan'
    Escribir '  Solo LEE SoftRestaurant: nunca cambia nada en el punto de venta.' 'DarkGray'
    Escribir ''
    Activar-Tls
    $u = $Url
    if (-not $u) { $u = $URL_POR_DEFECTO }
    if (-not $u -or $u -like '__*') { $u = 'https://cuentanos.com.mx' }

    $cod = $Codigo
    if (-not $cod) { $cod = $env:CUENTANOS_CODIGO }
    if (-not $cod -and -not $Probar) {
        Escribir '  En Cuéntanos: Puntos > Premios y configuración > Conexión con SoftRestaurant > "Generar código".' 'Gray'
        $cod = Read-Host '  Escribe el código de 6 dígitos'
    }
    if ($cod) { $cod = ($cod -replace '\D', '') }
    if (-not $Probar -and ($cod.Length -ne 6)) { throw 'El código son 6 dígitos. Genera uno en Cuéntanos y vuelve a correr el instalador.' }

    Escribir '  1/4  Buscando la base de SoftRestaurant...' 'White'
    $sel = Elegir-Conexion
    if (-not $sel) {
        Escribir '       No se pudo entrar al SQL Server de SoftRestaurant con los accesos automáticos.' 'Yellow'
        if ($Probar) { throw 'No se encontró la base de SoftRestaurant.' }
        $script:UsuarioSql = Read-Host '       Usuario de SQL Server (Enter = sa)'
        if (-not $script:UsuarioSql) { $script:UsuarioSql = 'sa' }
        $seg = Read-Host '       Contraseña de ese usuario' -AsSecureString
        $script:PasswordSql = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($seg))
        $UsuarioSql = $script:UsuarioSql; $PasswordSql = $script:PasswordSql
        $sel = Elegir-Conexion
        if (-not $sel) { throw 'No se encontró la base de SoftRestaurant con ese usuario. Revisa que SoftRestaurant abra en esta PC (o indica -Servidor "PC\NATIONALSOFT" si la base está en otra PC).' }
    }
    $verSr = Version-SR (Cadena $sel.Servidor $sel.Base $sel.Acceso.Usuario $sel.Acceso.Password)
    Escribir ("       Encontrada: " + $sel.Base + ' en ' + $sel.Servidor + ' (entrando con ' + $sel.Acceso.Nombre + ')' + $(if ($verSr) { ", SoftRestaurant $verSr" } else { '' })) 'Green'

    Escribir '  2/4  Preparando el acceso de solo lectura...' 'White'
    $lector = $null
    if ($sel.Acceso.SoloLectura) {
        $lector = New-Object PSObject -Property @{ Usuario = $sel.Acceso.Usuario; Password = $sel.Acceso.Password; Modo = 'lector-yocontrolo' }
    }
    else {
        try { $lector = Crear-Lector $sel.Servidor $sel.Base $sel.Acceso } catch { Escribir ('       No se pudo crear el usuario de solo lectura: ' + $_.Exception.Message) 'Yellow' }
        if (-not $lector) {
            if ($sel.Acceso.Usuario) {
                $lector = New-Object PSObject -Property @{ Usuario = $sel.Acceso.Usuario; Password = $sel.Acceso.Password; Modo = 'usuario-indicado' }
                Escribir ('       Se usará el usuario ' + $sel.Acceso.Usuario + ' (solo para leer).') 'Yellow'
            }
            else {
                $lector = New-Object PSObject -Property @{ Usuario = $null; Password = $null; Modo = 'windows-system' }
                Escribir '       Se usará la cuenta SYSTEM de Windows.' 'Yellow'
            }
        }
    }
    Escribir ('       Acceso: ' + $(if ($lector.Usuario) { $lector.Usuario } else { 'Windows (SYSTEM)' })) 'Green'

    $config = New-Object PSObject -Property @{ Url = $u; Servidor = $sel.Servidor; Base = $sel.Base; Usuario = $lector.Usuario; Password = $lector.Password; Llave = $null; Modo = $lector.Modo; Sucursal = $null }

    if ($Probar) {
        Escribir '  Prueba: leyendo SoftRestaurant (no se manda nada)...' 'White'
        $r = Enviar $config -SoloMostrar
        Escribir ("       " + $r.Cuentas + ' cuentas cobradas o canceladas en las últimas ' + $HORAS_VENTANA + ' h y ' + $r.Abiertas + ' mesas abiertas.') 'Green'
        if ($r.Json.Length -lt 4000) { Escribir $r.Json 'DarkGray' } else { Escribir ($r.Json.Substring(0, 4000) + ' ...') 'DarkGray' }
        return
    }

    Escribir '  3/4  Vinculando con Cuéntanos...' 'White'
    $r = Http-Post ($u.TrimEnd('/') + '/api/pos/sr/pair') (Json-Texto @{ code = $cod }) $null
    if ($r.Codigo -ne 200) {
        $err = Json-Campo $r.Texto 'error'
        if (-not $err) { $err = "Cuéntanos respondió $($r.Codigo)" }
        throw $err
    }
    $config.Llave = Json-Campo $r.Texto 'token'
    $config.Sucursal = Json-Campo $r.Texto 'restaurantName'
    Escribir ('       Sucursal: ' + $config.Sucursal) 'Green'

    Escribir '  4/4  Instalando y mandando las cuentas...' 'White'
    Guardar-Config $config
    $texto = $script:TextoScript
    if ($texto) {
        $texto = $texto.Replace('__CUENTANOS_URL__', $u)
        [IO.File]::WriteAllText($ARCHIVO_SCRIPT, $texto, (New-Object Text.UTF8Encoding($true)))
    }
    $env_ = Enviar $config
    Escribir ("       Enviadas " + $env_.Cuentas + ' cuentas y ' + $env_.Abiertas + ' mesas abiertas.') 'Green'
    if (-not $SinTarea) { Instalar-Tarea }
    Log ('Instalado ' + $VERSION + ' para ' + $config.Sucursal + ' (' + $sel.Servidor + ' / ' + $sel.Base + ')')
    Escribir ''
    Escribir '  LISTO. El conector manda las cuentas cada minuto, aunque nadie inicie sesión.' 'Green'
    Escribir '  En Cuéntanos ya puedes elegir "Por consumo: desde SoftRestaurant".' 'Green'
    Escribir ''
}

function Mostrar-Estado {
    $c = Leer-Config
    if (-not $c) { Escribir 'El conector no está instalado en esta PC.' 'Yellow'; return }
    Escribir ("Sucursal: " + $c.Sucursal)
    Escribir ("Cuéntanos: " + $c.Url)
    Escribir ("SQL: " + $c.Servidor + ' / ' + $c.Base + ' (' + $(if ($c.Usuario) { $c.Usuario } else { 'SYSTEM' }) + ')')
    $t = & schtasks.exe /Query /TN $TAREA /FO LIST 2>&1
    Escribir ('Tarea: ' + $(if ($LASTEXITCODE -eq 0) { 'instalada' } else { 'NO instalada' }))
    if (Test-Path $ARCHIVO_LOG) { Escribir 'Últimos envíos:'; Get-Content $ARCHIVO_LOG -Tail 5 | ForEach-Object { Escribir ('  ' + $_) 'DarkGray' } }
}

# ───────────────────────── inicio ─────────────────────────

# Pruebas: cargar solo las funciones (tests/sr/).
if ($env:CUENTANOS_SR_SOLO_FUNCIONES -eq '1') { return }

if ($Sincronizar) { Sincronizar-Una; return }

try {
    if (-not (Es-Administrador) -and -not $Probar -and -not $Estado) {
        Write-Host '  Se necesita permiso de administrador: Windows te lo va a pedir.' -ForegroundColor Yellow
        $tmp = Join-Path $env:TEMP 'cuentanos-sr.ps1'
        [IO.File]::WriteAllText($tmp, $script:TextoScript, (New-Object Text.UTF8Encoding($true)))
        $args_ = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', "`"$tmp`"")
        foreach ($p in @('Codigo', 'Servidor', 'Base', 'UsuarioSql', 'PasswordSql', 'Url')) {
            $v = Get-Variable -Name $p -ValueOnly
            if (-not $v -and $p -eq 'Codigo') { $v = $env:CUENTANOS_CODIGO }
            if ($v) { $args_ += @("-$p", "`"$v`"") }
        }
        if ($Desinstalar) { $args_ += '-Desinstalar' }
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $args_ -Verb RunAs
        return
    }
    if ($Desinstalar) { Desinstalar-Todo; return }
    if ($Estado) { Mostrar-Estado; return }
    Instalar
}
catch {
    Write-Host ''
    Write-Host ('  ERROR: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host '  No se cambió nada en SoftRestaurant. Toma foto de esta ventana si necesitas ayuda.' -ForegroundColor DarkGray
    Log ('ERROR al instalar: ' + $_.Exception.Message)
}
