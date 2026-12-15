package mx.sitirt.encuestas.tablet

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import org.json.JSONObject

/**
 * La app se actualiza sola desde el release público `tablet-latest` de GitHub (lo publica el
 * workflow "APK tablet" desde main, ver docs/TABLET-APK.md).
 *
 * 1. Lee `version.json` ({versionCode, versionName, archivo, sha256}).
 * 2. Si el versionCode es mayor que el instalado, descarga el APK del mismo lugar y comprueba su
 *    SHA-256. Android además exige que venga firmado con la misma llave.
 * 3. Lo instala con PackageInstaller. Si la app es "device owner" (bloqueo total) se instala sin
 *    que nadie toque nada; si no, Android pide confirmarlo en pantalla (solo desde el menú).
 */
object AppUpdater {
    private const val TAG = "AppUpdater"
    private const val TIMEOUT_MS = 15_000
    private const val MAX_MANIFEST_CHARS = 4096
    private const val ACTION_RESULT = "mx.sitirt.encuestas.tablet.UPDATE_RESULT"

    val MANIFEST_URL: String = BuildConfig.UPDATE_MANIFEST_URL

    data class Info(val versionCode: Int, val versionName: String, val archivo: String, val sha256: String)

    /** Valida el version.json. null si no trae lo necesario o el nombre del APK no es nuestro. */
    fun parse(body: String): Info? =
        try {
            val json = JSONObject(body)
            val info = Info(
                versionCode = json.optInt("versionCode", -1),
                versionName = json.optString("versionName"),
                archivo = json.optString("archivo"),
                sha256 = json.optString("sha256").lowercase(),
            )
            info.takeIf { valid(it) }
        } catch (_: Exception) {
            null
        }

    fun valid(info: Info): Boolean =
        info.versionCode > 0 &&
            Regex("^cuentanos-tablet-[0-9][0-9.]*-[0-9]+\\.apk$").matches(info.archivo) &&
            Regex("^[0-9a-f]{64}$").matches(info.sha256)

    fun isNewer(info: Info, installedCode: Int = BuildConfig.VERSION_CODE): Boolean = info.versionCode > installedCode

    /** El APK siempre se baja de la misma carpeta que version.json. */
    fun apkUrl(info: Info, manifestUrl: String = MANIFEST_URL): String =
        manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1) + info.archivo

    /** Bloquea: llamar fuera del hilo principal. null sin internet o sin versión nueva. */
    fun check(): Info? {
        var conn: HttpURLConnection? = null
        return try {
            conn = open(MANIFEST_URL)
            if (conn.responseCode != 200) return null
            val body = conn.inputStream.bufferedReader().use { r ->
                val buf = CharArray(MAX_MANIFEST_CHARS)
                val n = r.read(buf)
                if (n > 0) String(buf, 0, n) else ""
            }
            parse(body)?.takeIf { isNewer(it) }
        } catch (e: Exception) {
            Log.i(TAG, "Sin poder revisar actualizaciones: ${e.message}")
            null
        } finally {
            conn?.disconnect()
        }
    }

    /** Bloquea. Descarga y comprueba el SHA-256; null si algo falla (y borra lo descargado). */
    fun download(context: Context, info: Info): File? {
        val dir = File(context.cacheDir, "actualizacion").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, info.archivo)
        var conn: HttpURLConnection? = null
        return try {
            conn = open(apkUrl(info))
            if (conn.responseCode != 200) return null
            val digest = MessageDigest.getInstance("SHA-256")
            conn.inputStream.use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
            val hash = digest.digest().joinToString("") { "%02x".format(it) }
            if (hash != info.sha256) {
                Log.w(TAG, "SHA-256 no coincide (esperado ${info.sha256}, llegó $hash): no se instala")
                file.delete()
                null
            } else {
                file
            }
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo descargar la actualización: ${e.message}")
            file.delete()
            null
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Instala el APK. Como "device owner" Android no pregunta nada; si no, el resultado llega con
     * STATUS_PENDING_USER_ACTION y UpdateResultReceiver abre la confirmación de Android.
     */
    fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("app.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val pending = PendingIntent.getBroadcast(
                context,
                sessionId,
                Intent(context, UpdateResultReceiver::class.java).setAction(ACTION_RESULT),
                flags,
            )
            session.commit(pending.intentSender)
        }
    }

    private fun open(url: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = TIMEOUT_MS
            readTimeout = TIMEOUT_MS
            useCaches = false
            instanceFollowRedirects = true // GitHub manda el archivo desde otro servidor (https → https)
            setRequestProperty("Cache-Control", "no-cache")
        }

    /** Resultado de PackageInstaller. */
    class UpdateResultReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            when (status) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    // Sin bloqueo total Android pide confirmarlo: solo llega aquí desde el menú del personal.
                    @Suppress("DEPRECATION")
                    val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                PackageInstaller.STATUS_SUCCESS -> Log.i(TAG, "Actualización instalada")
                else -> Log.w(TAG, "La actualización no se instaló ($status): ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
            }
        }
    }

    /** Después de actualizarse, vuelve a abrir la encuesta (Android cierra la app al reemplazarla). */
    class ReplacedReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
            try {
                context.startActivity(
                    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (e: Exception) {
                Log.w(TAG, "No se pudo reabrir la app después de actualizar: ${e.message}")
            }
        }
    }
}
