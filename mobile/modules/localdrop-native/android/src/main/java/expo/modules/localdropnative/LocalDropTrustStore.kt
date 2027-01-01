package expo.modules.localdropnative

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Stores Auto-receive mode and secret-token-verified trusted devices in private SharedPreferences.
 * Incoming trust requires matching the exact 256-bit secret token in constant time — never just device ID or name.
 */
class LocalDropTrustStore(context: Context) {
    data class TrustedDeviceRecord(
        val id: String,
        val name: String,
        val type: String,
        val ip: String,
        val trustToken: String,
        val pairedAtMs: Long
    ) {
        fun toPublicMap(): Map<String, Any?> = mapOf(
            "id" to id,
            "name" to name,
            "type" to type,
            "ip" to ip,
            "pairedAtMs" to pairedAtMs.toDouble()
        )
    }

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()

    @Volatile
    private var cachedMode: String = normalizeMode(prefs.getString(KEY_MODE, MODE_OFF))

    fun getAutoReceiveMode(): String = cachedMode

    fun setAutoReceiveMode(rawMode: String): String {
        val clean = normalizeMode(rawMode)
        synchronized(lock) {
            cachedMode = clean
            prefs.edit().putString(KEY_MODE, clean).apply()
        }
        return clean
    }

    fun listTrustedDevices(): List<Map<String, Any?>> {
        synchronized(lock) {
            return readIncomingMapLocked().values
                .sortedByDescending { it.pairedAtMs }
                .map { it.toPublicMap() }
        }
    }

    /**
     * Generates and persists a fresh 256-bit secret token for an incoming sender marked "Always accept".
     * Returns the secret token so the sender can store it from the accept response.
     */
    fun trustIncomingDevice(
        id: String,
        name: String,
        type: String,
        ip: String
    ): String {
        val cleanId = id.trim().take(64)
        require(cleanId.isNotEmpty()) { "Invalid device id" }
        val cleanName = name.trim().take(48).ifEmpty { "Trusted device" }
        val cleanType = type.trim().lowercase().ifEmpty { "phone" }
        val cleanIp = ip.trim().take(64)
        val token = LocalDropSecurity.generateToken()
        val now = System.currentTimeMillis()

        synchronized(lock) {
            val map = readIncomingMapLocked()
            map[cleanId] = TrustedDeviceRecord(
                id = cleanId,
                name = cleanName,
                type = cleanType,
                ip = cleanIp,
                trustToken = token,
                pairedAtMs = now
            )
            writeIncomingMapLocked(map)
        }
        return token
    }

    /**
     * Verifies an incoming request strictly using the stored secret token in constant time.
     * Matching device ID or name alone always returns false.
     */
    fun verifyIncomingTrust(senderId: String, providedToken: String?): Boolean {
        val cleanId = senderId.trim()
        val cleanProvided = providedToken?.trim().orEmpty()
        if (cleanId.isEmpty() || cleanProvided.length < MIN_TOKEN_LENGTH) {
            return false
        }
        val expected = synchronized(lock) {
            readIncomingMapLocked()[cleanId]?.trustToken.orEmpty()
        }
        if (expected.length < MIN_TOKEN_LENGTH) return false
        return LocalDropSecurity.constantTimeEquals(expected, cleanProvided)
    }

    fun updateTrustedDeviceMetadata(senderId: String, name: String, ip: String) {
        val cleanId = senderId.trim()
        if (cleanId.isEmpty()) return
        synchronized(lock) {
            val map = readIncomingMapLocked()
            val existing = map[cleanId] ?: return
            val updatedName = name.trim().take(48).ifEmpty { existing.name }
            val updatedIp = ip.trim().take(64).ifEmpty { existing.ip }
            if (updatedName == existing.name && updatedIp == existing.ip) return
            map[cleanId] = existing.copy(name = updatedName, ip = updatedIp)
            writeIncomingMapLocked(map)
        }
    }

    fun removeTrustedDevice(deviceId: String): Boolean {
        val cleanId = deviceId.trim()
        if (cleanId.isEmpty()) return false
        synchronized(lock) {
            val map = readIncomingMapLocked()
            val removed = map.remove(cleanId) != null
            if (removed) {
                writeIncomingMapLocked(map)
            }
            return removed
        }
    }

    /**
     * Stores the secret token issued by a receiver when they marked us "Always accept".
     */
    fun saveOutgoingTrustToken(peerId: String, trustToken: String) {
        val cleanId = peerId.trim().take(64)
        val cleanToken = trustToken.trim()
        if (cleanId.isEmpty() || cleanToken.length < MIN_TOKEN_LENGTH || cleanToken.length > MAX_TOKEN_LENGTH) {
            return
        }
        synchronized(lock) {
            val obj = readOutgoingObjectLocked()
            obj.put(cleanId, cleanToken)
            prefs.edit().putString(KEY_OUTGOING_TOKENS, obj.toString()).apply()
        }
    }

    fun getOutgoingTrustToken(peerId: String): String? {
        val cleanId = peerId.trim()
        if (cleanId.isEmpty()) return null
        return synchronized(lock) {
            readOutgoingObjectLocked().optString(cleanId, "").takeIf { it.length >= MIN_TOKEN_LENGTH }
        }
    }

    private fun readIncomingMapLocked(): LinkedHashMap<String, TrustedDeviceRecord> {
        val result = linkedMapOf<String, TrustedDeviceRecord>()
        val raw = prefs.getString(KEY_INCOMING_TRUSTED, null) ?: return result
        val arr = runCatching { JSONArray(raw) }.getOrNull() ?: return result
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id", "").trim()
            val token = obj.optString("trustToken", "").trim()
            if (id.isEmpty() || token.length < MIN_TOKEN_LENGTH) continue
            result[id] = TrustedDeviceRecord(
                id = id,
                name = obj.optString("name", "Trusted device").trim().ifEmpty { "Trusted device" },
                type = obj.optString("type", "phone").trim().ifEmpty { "phone" },
                ip = obj.optString("ip", "").trim(),
                trustToken = token,
                pairedAtMs = obj.optLong("pairedAtMs", 0L)
            )
        }
        return result
    }

    private fun writeIncomingMapLocked(map: Map<String, TrustedDeviceRecord>) {
        val arr = JSONArray()
        for (record in map.values) {
            arr.put(
                JSONObject()
                    .put("id", record.id)
                    .put("name", record.name)
                    .put("type", record.type)
                    .put("ip", record.ip)
                    .put("trustToken", record.trustToken)
                    .put("pairedAtMs", record.pairedAtMs)
            )
        }
        prefs.edit().putString(KEY_INCOMING_TRUSTED, arr.toString()).apply()
    }

    private fun readOutgoingObjectLocked(): JSONObject {
        val raw = prefs.getString(KEY_OUTGOING_TOKENS, null) ?: return JSONObject()
        return runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    }

    companion object {
        const val MODE_OFF = "off"
        const val MODE_TRUSTED = "trusted"
        const val MODE_EVERYONE = "everyone"

        private const val PREFS_NAME = "localdrop_trust_store"
        private const val KEY_MODE = "auto_receive_mode"
        private const val KEY_INCOMING_TRUSTED = "incoming_trusted_devices"
        private const val KEY_OUTGOING_TOKENS = "outgoing_trust_tokens"
        private const val MIN_TOKEN_LENGTH = 32
        private const val MAX_TOKEN_LENGTH = 256

        fun normalizeMode(raw: String?): String = when (raw?.trim()?.lowercase()) {
            MODE_TRUSTED -> MODE_TRUSTED
            MODE_EVERYONE -> MODE_EVERYONE
            else -> MODE_OFF
        }
    }
}
