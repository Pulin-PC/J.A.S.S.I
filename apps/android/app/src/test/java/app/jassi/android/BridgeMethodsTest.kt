package app.jassi.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeMethodsTest {
    @Test fun `password sign-in is offered in debug builds only`() {
        assertTrue("accountPassword" in BridgeMethods.names(debug = true))
        assertFalse("accountPassword" in BridgeMethods.names(debug = false))
    }

    @Test fun `account and relay methods are in every build`() {
        for (debug in listOf(true, false)) {
            for (m in listOf("accountInfo", "accountStart", "accountSignOut", "relayCall", "pair", "unpair")) {
                assertTrue("$m debug=$debug", m in BridgeMethods.names(debug))
            }
            assertFalse("relay is a property, not a method", "relay" in BridgeMethods.names(debug))
        }
    }
}
