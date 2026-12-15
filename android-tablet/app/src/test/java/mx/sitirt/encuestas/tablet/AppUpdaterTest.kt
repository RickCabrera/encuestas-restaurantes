package mx.sitirt.encuestas.tablet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdaterTest {
    private val sha = "a".repeat(64)
    private fun info(code: Int = 20, archivo: String = "cuentanos-tablet-1.1.0-20.apk", hash: String = sha) =
        AppUpdater.Info(code, "1.1.0", archivo, hash)

    @Test
    fun `se actualiza desde el release tablet-latest`() {
        assertEquals(
            "https://github.com/RickCabrera/encuestas-restaurantes/releases/download/tablet-latest/version.json",
            AppUpdater.MANIFEST_URL,
        )
    }

    @Test
    fun `solo acepta un APK nuestro con SHA-256 valido`() {
        assertTrue(AppUpdater.valid(info()))
        assertFalse(AppUpdater.valid(info(archivo = "otra-app.apk")))
        assertFalse(AppUpdater.valid(info(archivo = "../cuentanos-tablet-1.1.0-20.apk")))
        assertFalse(AppUpdater.valid(info(hash = "1234")))
        assertFalse(AppUpdater.valid(info(code = 0)))
    }

    @Test
    fun `solo instala si el versionCode es mayor`() {
        assertTrue(AppUpdater.isNewer(info(code = 13), installedCode = 12))
        assertFalse(AppUpdater.isNewer(info(code = 12), installedCode = 12))
        assertFalse(AppUpdater.isNewer(info(code = 11), installedCode = 12))
    }

    @Test
    fun `el APK se baja de la misma carpeta que version_json`() {
        assertEquals(
            "https://example.test/r/tablet-latest/cuentanos-tablet-1.1.0-20.apk",
            AppUpdater.apkUrl(info(), "https://example.test/r/tablet-latest/version.json"),
        )
    }
}
