package expo.modules.localdropnative

import androidx.core.content.FileProvider

/**
 * Dedicated FileProvider for staging received .apk files to Android's package installer.
 * Subclassed to avoid authority collisions with other Expo FileProvider declarations.
 */
class LocalDropFileProvider : FileProvider()
