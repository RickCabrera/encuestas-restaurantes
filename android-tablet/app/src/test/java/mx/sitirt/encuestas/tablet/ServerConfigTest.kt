package mx.sitirt.encuestas.tablet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerConfigTest {
    private val default = "https://cuentanos.com.mx"
    private val retired = listOf("encuestas.sitirt.mx")

    @Test
    fun `recien instalada usa el servidor de fabrica`() {
        assertEquals(default, ServerConfig.upgradeTarget(null, default, retired))
    }

    @Test
    fun `el dominio retirado se muda al actual`() {
        assertEquals(default, ServerConfig.upgradeTarget("https://encuestas.sitirt.mx", default, retired))
        assertEquals(default, ServerConfig.upgradeTarget("http://encuestas.sitirt.mx", default, retired))
        assertEquals(default, ServerConfig.upgradeTarget("https://ENCUESTAS.sitirt.mx:443", default, retired))
    }

    @Test
    fun `otras direcciones se quedan como estan`() {
        assertNull(ServerConfig.upgradeTarget(default, default, retired))
        assertNull(ServerConfig.upgradeTarget("http://192.168.1.50:3000", default, retired))
        assertNull(ServerConfig.upgradeTarget("https://otro.sitirt.mx", default, retired))
        assertNull(ServerConfig.upgradeTarget("https://encuestas.sitirt.mx.evil.com", default, retired))
    }
}
