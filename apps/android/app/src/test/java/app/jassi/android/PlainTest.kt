package app.jassi.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class PlainTest {
    private val apps = listOf("com.ril.ajio" to "AJIO", "com.myntra.android" to "Myntra", "com.google.android.apps.maps" to "Maps",
        "in.amazon.mShop.android.shopping" to "Amazon Shopping", "com.amazon.mp3" to "Amazon Music", "com.android.chrome" to "Chrome")

    @Test fun appsAreFoundByWhatPeopleCallThem() {
        assertEquals("com.ril.ajio", AppMatch.find(apps, "ajio", "", emptyList()))
        assertEquals("com.ril.ajio", AppMatch.find(apps, "Ajio app", "", emptyList()))
        assertEquals("in.amazon.mShop.android.shopping", AppMatch.find(apps, "amazon", "", listOf("in.amazon.mshop.android.shopping")))
        assertEquals("com.google.android.apps.maps", AppMatch.find(apps, "google maps", "", listOf("com.google.android.apps.maps")))
        assertNull(AppMatch.find(apps, "meesho", "", listOf("com.meesho.supply")))
        assertNull(AppMatch.find(apps, "am", "", emptyList()))
    }

    @Test fun navigationStartsByItself() {
        assertEquals("google.navigation:q=Lal%20Bagh&mode=d", NavLinks.turnByTurn("Lal%20Bagh", "driving"))
        assertEquals("google.navigation:q=x&mode=l", NavLinks.turnByTurn("x", "two-wheeler"))
        assertNull(NavLinks.turnByTurn("x", "transit"))
        assertTrue(NavLinks.web("x", "walking").endsWith("travelmode=walking&dir_action=navigate"))
    }

    @Test fun alarmAndRepeatTimes() {
        val utc = TimeZone.getTimeZone("UTC")
        fun t(day: Int, h: Int, m: Int) = Calendar.getInstance(utc).apply { clear(); set(2026, Calendar.NOVEMBER, day, h, m) }.timeInMillis
        val monday = t(30, 10, 0)
        assertEquals(t(30, 18, 30), AlarmTimes.next(monday, 18, 30, emptyList(), utc))
        assertEquals(t(31, 7, 0), AlarmTimes.next(monday, 7, 0, emptyList(), utc))
        assertEquals(t(30 + 5, 7, 0), AlarmTimes.next(monday, 7, 0, listOf(Calendar.SATURDAY), utc))
        assertEquals(t(31, 9, 0), AlarmTimes.repeat(t(30, 9, 0), "daily", monday, utc))
        assertEquals(t(30 + 7, 9, 0), AlarmTimes.repeat(t(30 + 4, 9, 0), "weekdays", t(30 + 4, 10, 0), utc))
        assertEquals(0L, AlarmTimes.repeat(monday, "", monday, utc))
    }

    @Test fun onlyTheWatchedChatCounts() {
        assertTrue(ChatNames.watched("Aditi Sinha (2 messages)", listOf("Aditi Sinha")))
        assertTrue(ChatNames.watched("Family: Mom", listOf("family")))
        assertFalse(ChatNames.watched("Aditi", listOf("Aditi Sinha")))
        assertFalse(ChatNames.watched("Aditi Sharma", listOf("Aditi")))
    }
}
