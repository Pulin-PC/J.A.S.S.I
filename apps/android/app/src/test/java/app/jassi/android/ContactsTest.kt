package app.jassi.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ContactsTest {
    @Test fun everyWordMustMatch() {
        val (where, args) = Contacts.filter("  pulin   chaudhari ")!!
        assertEquals(2, where.split(" AND ").size)
        assertArrayEquals(arrayOf("%pulin%", "%chaudhari%"), args)
    }

    @Test fun wildcardsAreOrdinaryLetters() {
        assertArrayEquals(arrayOf("%\\%%", "%a\\_b%"), Contacts.filter("% a_b")!!.second)
    }

    @Test fun emptyOrHugeNamesNeverReadTheAddressBook() {
        assertNull(Contacts.filter("   "))
        assertNull(Contacts.filter("a".repeat(81)))
    }
}
