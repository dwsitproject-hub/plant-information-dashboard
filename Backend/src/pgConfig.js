import fs from 'node:fs'

/**
 * TLS settings for the database connection, from the environment (HA guideline R7).
 *
 *   DATABASE_SSL_MODE   unset or "disable"  no TLS setting from here: the connection string decides, as before
 *                       "require"           TLS, and the server certificate is checked
 *                       "no-verify"         TLS without checking the certificate (testing only)
 *   DATABASE_SSL_CA     path to the CA file (the ApsaraDB CA). In node-pg "require" also checks the
 *                       certificate, so without the CA the connection fails: that is intended.
 *
 * Leave `sslmode=` out of DATABASE_URL when using these: the connection string wins over this setting.
 */
export function pgSsl(env = process.env, readFile = (file) => fs.readFileSync(file, 'utf8')) {
  const mode = String(env.DATABASE_SSL_MODE ?? '').trim().toLowerCase()
  if (!mode || mode === 'disable') return undefined
  if (mode === 'no-verify') return { rejectUnauthorized: false }
  if (mode !== 'require') {
    throw new Error(`DATABASE_SSL_MODE must be disable, require or no-verify (got "${env.DATABASE_SSL_MODE}")`)
  }
  const caFile = String(env.DATABASE_SSL_CA ?? '').trim()
  return caFile ? { rejectUnauthorized: true, ca: readFile(caFile) } : { rejectUnauthorized: true }
}

/** The options every pool in this app starts from: the connection string plus the TLS setting, if any. */
export function pgPoolConfig(env = process.env, readFile) {
  const ssl = pgSsl(env, readFile)
  return ssl ? { connectionString: env.DATABASE_URL, ssl } : { connectionString: env.DATABASE_URL }
}
