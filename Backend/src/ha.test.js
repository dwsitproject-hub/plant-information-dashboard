import test from 'node:test'
import assert from 'node:assert/strict'
import { pgPoolConfig, pgSsl } from './pgConfig.js'
import { weakSecretProblems } from './startupChecks.js'

test('database TLS is off unless the environment asks for it', () => {
  assert.equal(pgSsl({}), undefined)
  assert.equal(pgSsl({ DATABASE_SSL_MODE: 'disable' }), undefined)
  assert.deepEqual(pgPoolConfig({ DATABASE_URL: 'postgresql://u@h/db' }), { connectionString: 'postgresql://u@h/db' })
})

test('require checks the certificate and loads the CA file', () => {
  assert.deepEqual(pgSsl({ DATABASE_SSL_MODE: 'require' }), { rejectUnauthorized: true })
  const read = (file) => `pem of ${file}`
  assert.deepEqual(
    pgSsl({ DATABASE_SSL_MODE: ' Require ', DATABASE_SSL_CA: '/app/certs/ca.pem' }, read),
    { rejectUnauthorized: true, ca: 'pem of /app/certs/ca.pem' },
  )
  assert.deepEqual(pgSsl({ DATABASE_SSL_MODE: 'no-verify' }), { rejectUnauthorized: false })
  const config = pgPoolConfig({ DATABASE_URL: 'postgresql://u@h/db', DATABASE_SSL_MODE: 'require' })
  assert.equal(config.connectionString, 'postgresql://u@h/db')
  assert.equal(config.ssl.rejectUnauthorized, true)
})

test('an unknown TLS mode stops the start instead of connecting unprotected', () => {
  assert.throws(() => pgSsl({ DATABASE_SSL_MODE: 'prefer' }), /DATABASE_SSL_MODE/)
})

test('weak or missing JWT secrets are reported', () => {
  assert.deepEqual(weakSecretProblems({ JWT_SECRET: 'x'.repeat(40) }), [])
  assert.deepEqual(weakSecretProblems({}), ['JWT_SECRET is not set'])
  assert.ok(weakSecretProblems({ JWT_SECRET: 'short' }).some((p) => /shorter/.test(p)))
  assert.ok(weakSecretProblems({ JWT_SECRET: 'FILL_jwt_secret_with_a_long_random_value_here' }).some((p) => /placeholder/.test(p)))
})
