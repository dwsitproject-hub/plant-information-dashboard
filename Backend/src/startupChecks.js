/**
 * Secrets that make a node unsafe to run beside another one (HA guideline, "Weak secrets"): every node must
 * sign and verify with the same JWT_SECRET, so a missing, short or well-known value is a problem on all of them.
 *
 * Returns the problems found. index.js logs them as warnings; with STRICT_SECRETS=true it refuses to start.
 */
const KNOWN_WEAK = new Set(['changeme', 'change-me', 'secret', 'dev-secret', 'jwt-secret', 'password', 'test', 'default'])

export function weakSecretProblems(env = process.env) {
  const jwt = String(env.JWT_SECRET ?? '')
  if (!jwt) return ['JWT_SECRET is not set']
  const problems = []
  if (jwt.length < 32) problems.push('JWT_SECRET is shorter than 32 characters')
  if (KNOWN_WEAK.has(jwt.toLowerCase()) || /^FILL_/i.test(jwt)) problems.push('JWT_SECRET is a placeholder or default value')
  return problems
}
