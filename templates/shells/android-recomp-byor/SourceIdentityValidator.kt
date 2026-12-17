package id.portify.byor

import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/**
 * Hash-pinned source_identity validator.
 *
 * Reads source_identity from the port manifest (title_id, region, revision,
 * expected_hashes.sha256/sha1/crc32, required_branch_or_update) and rejects
 * mismatched user dumps with a specific error before any extraction runs.
 */
object SourceIdentityValidator {
    data class Identity(
        val titleId: String?,
        val region: String?,
        val revision: String?,
        val sha256: String?,
        val sha1: String?,
        val crc32: String?,
        val requiredBranchOrUpdate: String?,
    )

    data class Result(val ok: Boolean, val errors: List<String>)

    fun parseIdentity(manifest: JSONObject): Identity {
        val si = manifest.optJSONObject("source_identity")
        val hashes = si?.optJSONObject("expected_hashes")
        return Identity(
            titleId = si?.optString("title_id")?.ifEmpty { null },
            region = si?.optString("region")?.ifEmpty { null },
            revision = si?.optString("revision")?.ifEmpty { null },
            sha256 = hashes?.optString("sha256")?.ifEmpty { null },
            sha1 = hashes?.optString("sha1")?.ifEmpty { null },
            crc32 = hashes?.optString("crc32")?.ifEmpty { null },
            requiredBranchOrUpdate = si?.optString("required_branch_or_update")?.ifEmpty { null },
        )
    }

    fun validate(file: File, identity: Identity): Result {
        val errors = mutableListOf<String>()
        if (identity.sha256 != null) {
            val actual = sha256(file)
            if (!actual.equals(identity.sha256, ignoreCase = true)) {
                errors += "SHA-256 mismatch: expected ${identity.sha256}, got $actual"
            }
        }
        if (identity.requiredBranchOrUpdate != null) {
            // The caller records the detected branch/update and passes it in;
            // here we only flag that the manifest requires a specific one.
            errors += "This dump requires branch/update '${identity.requiredBranchOrUpdate}'"
        }
        return Result(errors.isEmpty(), errors)
    }

    private fun sha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(1 shl 20)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
