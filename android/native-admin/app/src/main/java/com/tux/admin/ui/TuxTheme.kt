package com.tux.admin.ui

import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.unit.dp

private val Light = lightColorScheme(
    primary=Color(0xFF1F6B52), onPrimary=Color.White,
    secondary=Color(0xFF526371), onSecondary=Color.White,
    secondaryContainer=Color(0xFFE5F3EC),onSecondaryContainer=Color(0xFF17633F),
    tertiary=Color(0xFF526371),onTertiary=Color.White,
    tertiaryContainer=Color(0xFFE2E9ED),onTertiaryContainer=Color(0xFF253743),
    surfaceContainerLowest=Color.White,surfaceContainerLow=Color(0xFFF7F9FA),
    surfaceContainer=Color(0xFFEDF1F3),surfaceContainerHigh=Color(0xFFE7ECEF),surfaceContainerHighest=Color(0xFFDFE6E9),
    background=Color(0xFFF0F3F5), onBackground=Color(0xFF17222A),
    surface=Color.White,onSurface=Color(0xFF17222A),
    surfaceVariant=Color(0xFFF5F7F9),onSurfaceVariant=Color(0xFF526371),
    outline=Color(0xFF637783),outlineVariant=Color(0xFFD8E0E5),
    primaryContainer=Color(0xFFE5F3EC),onPrimaryContainer=Color(0xFF17633F),
    error=Color(0xFFA61B29),onError=Color.White,errorContainer=Color(0xFFFFF0F1),
    onErrorContainer=Color(0xFFA61B29)
)
private val Dark = darkColorScheme(
    primary=Color(0xFF96D8B7), onPrimary=Color(0xFF12392A),
    secondary=Color(0xFFA8B5BB), onSecondary=Color(0xFF141816),
    secondaryContainer=Color(0xFF234A39),onSecondaryContainer=Color(0xFFAEE6C7),
    tertiary=Color(0xFFA8B5BB),onTertiary=Color(0xFF141816),
    tertiaryContainer=Color(0xFF35413C),onTertiaryContainer=Color(0xFFE7EEEA),
    surfaceContainerLowest=Color(0xFF0D120F),surfaceContainerLow=Color(0xFF171D19),
    surfaceContainer=Color(0xFF1E2621),surfaceContainerHigh=Color(0xFF27312B),surfaceContainerHighest=Color(0xFF303C34),
    background=Color(0xFF101513), onBackground=Color(0xFFE7EEEA),
    surface=Color(0xFF1A201D),onSurface=Color(0xFFE7EEEA),
    surfaceVariant=Color(0xFF252F2A),onSurfaceVariant=Color(0xFFB2C0B9),
    outline=Color(0xFF83938B),outlineVariant=Color(0xFF38443F),
    primaryContainer=Color(0xFF234A39),onPrimaryContainer=Color(0xFFAEE6C7),
    error=Color(0xFFF06B61),onError=Color(0xFF351615),errorContainer=Color(0xFF47231F),
    onErrorContainer=Color(0xFFFFB4AB)
)
@Composable fun TuxTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable ()->Unit) {
    MaterialTheme(colorScheme=if(dark) Dark else Light,
        shapes=Shapes(extraSmall=RoundedCornerShape(10.dp),small=RoundedCornerShape(12.dp),medium=RoundedCornerShape(14.dp),
            large=RoundedCornerShape(20.dp),extraLarge=RoundedCornerShape(24.dp)),content=content)
}
