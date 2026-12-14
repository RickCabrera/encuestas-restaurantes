package mx.sitirt.encuestas.tablet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerConfigTest {
    @Test
    fun `el servidor predeterminado es el dominio de Cuéntanos`() {
        assertEquals("https://cuentanos.com.mx", ServerConfig.DEFAULT_SERVER)
    }

    @Test
    fun `reconoce las direcciones anteriores de la nube`() {
        assertTrue(ServerConfig.isLegacyCloud("https://encuestas-restaurantes-production.up.railway.app"))
        assertTrue(ServerConfig.isLegacyCloud("https://ENCUESTAS.sitirt.mx"))
        assertFalse(ServerConfig.isLegacyCloud("https://cuentanos.com.mx"))
        assertFalse(ServerConfig.isLegacyCloud("http://192.168.1.50:3000"))
        assertFalse(ServerConfig.isLegacyCloud("no es una dirección"))
    }
}
