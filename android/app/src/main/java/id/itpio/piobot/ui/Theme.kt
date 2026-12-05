package id.itpio.piobot.ui

import android.app.Activity
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import org.json.JSONArray
import org.json.JSONObject

// Warna PioAssist (acc.html :root). Bawaan ikut tema HP; bisa dipaksa terang atau gelap di menu Akun.
private val Dark = darkColorScheme(
    background = Color(0xFF0B1014), surface = Color(0xFF11191F), surfaceVariant = Color(0xFF172229),
    onBackground = Color(0xFFEEF4F4), onSurface = Color(0xFFEEF4F4), onSurfaceVariant = Color(0xFF96A9AE),
    primary = Color(0xFF75EFC0), onPrimary = Color(0xFF0B1014), secondary = Color(0xFF82B9FF), onSecondary = Color(0xFF0B1014),
    tertiary = Color(0xFFE2B47A), error = Color(0xFFFF8B83), outline = Color(0xFF304149), outlineVariant = Color(0xFF25343C),
    primaryContainer = Color(0xFF173A30), onPrimaryContainer = Color(0xFF75EFC0), secondaryContainer = Color(0xFF172229), onSecondaryContainer = Color(0xFFEEF4F4)
)
private val Light = lightColorScheme(
    background = Color(0xFFF2F6F7), surface = Color(0xFFFFFFFF), surfaceVariant = Color(0xFFF3F7F8),
    onBackground = Color(0xFF182B32), onSurface = Color(0xFF182B32), onSurfaceVariant = Color(0xFF4D626A),
    primary = Color(0xFF087F66), onPrimary = Color.White, secondary = Color(0xFF347AC4), onSecondary = Color.White,
    tertiary = Color(0xFF835710), error = Color(0xFFB73530), outline = Color(0xFFC7D5D9), outlineVariant = Color(0xFFD5E0E3),
    primaryContainer = Color(0xFFD8F3EA), onPrimaryContainer = Color(0xFF087F66), secondaryContainer = Color(0xFFE6EEF0), onSecondaryContainer = Color(0xFF182B32)
)

val THEME_OPTIONS = listOf("system" to "Ikuti HP", "light" to "Terang", "dark" to "Gelap")

@Composable
fun PioTheme(mode: String, content: @Composable () -> Unit) {
    val light = when (mode) {
        "light" -> true
        "dark" -> false
        else -> !isSystemInDarkTheme()
    }
    val scheme = if (light) Light else Dark
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as Activity).window
            @Suppress("DEPRECATION")
            window.statusBarColor = scheme.background.toArgb()
            @Suppress("DEPRECATION")
            window.navigationBarColor = scheme.background.toArgb()
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = light
                isAppearanceLightNavigationBars = light
            }
        }
    }
    MaterialTheme(colorScheme = scheme, content = content)
}

val LEVEL_LABEL = mapOf("urgent" to "Urgent", "hard" to "Hard", "medium" to "Medium", "low" to "Low")

@Composable
fun levelColor(level: String): Color = when (level) {
    "urgent" -> MaterialTheme.colorScheme.error
    "hard" -> MaterialTheme.colorScheme.tertiary
    "medium" -> MaterialTheme.colorScheme.secondary
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

@Composable
fun Pill(text: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Box(
        Modifier
            .border(1.dp, color.copy(alpha = 0.7f), RoundedCornerShape(99.dp))
            .background(color.copy(alpha = 0.08f), RoundedCornerShape(99.dp))
            .padding(horizontal = 8.dp, vertical = 2.dp)
    ) { Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Medium) }
}

fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }

/** "2026-12-04T03:00:00Z" → "4 Des 10.00" (WIB, zona HP). */
fun shortTime(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return try {
        val instant = java.time.OffsetDateTime.parse(iso).toInstant()
        java.time.format.DateTimeFormatter.ofPattern("d MMM HH.mm", java.util.Locale("id", "ID"))
            .withZone(java.time.ZoneId.systemDefault()).format(instant)
    } catch (e: Exception) {
        iso.take(16).replace('T', ' ')
    }
}
