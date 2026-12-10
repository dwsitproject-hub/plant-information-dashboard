/**
 * Parse an uploaded workbook in a separate, restricted process.
 *
 * The spreadsheet library (xlsx 0.18.5) has known advisories for hostile files, and the files here come from a
 * 3rd party by way of a site PIC. So the API never parses them itself: a child process with an empty environment,
 * a capped heap and a time limit does it, and the API only receives plain JSON back. A bad file can at worst
 * fail its own request.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'readChild.js')

export const DEFAULT_TIMEOUT_MS = 60_000
export const DEFAULT_HEAP_MB = 1024
const MAX_OUTPUT_BYTES = 100 * 1024 * 1024

let active = 0
export function activeParses() {
  return active
}

export class ParseRefused extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * @param {{ buffer: Buffer, profile: object, today: string }} input
 * @param {{ timeoutMs?: number, heapMb?: number, maxParallel?: number }} [options]
 * @returns {Promise<{ ok: true, parsed, daily, check } | { ok: false, code: string, message: string, problems?: string[] }>}
 */
export async function parseWorkbookIsolated({ buffer, profile, today }, options = {}) {
  const timeoutMs = options.timeoutMs ?? (Number(process.env.EXCEL_PARSE_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
  const heapMb = options.heapMb ?? (Number(process.env.EXCEL_PARSE_HEAP_MB) || DEFAULT_HEAP_MB)
  const maxParallel = options.maxParallel ?? (Number(process.env.EXCEL_PARSE_PARALLEL) || 2)
  // Each parse holds the workbook and a few hundred MB of heap. Beyond a couple at once, ask the caller to retry.
  if (active >= maxParallel) throw new ParseRefused('busy', 'Another workbook is being read. Try again in a minute.')
  active += 1

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pid-excel-'))
  const file = path.join(dir, 'workbook.xlsx')
  const resultFile = path.join(dir, 'result.json')
  try {
    fs.writeFileSync(file, buffer, { mode: 0o600 })
    return await new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, child], {
        // Nothing of the API's environment: no DATABASE_URL, no JWT_SECRET.
        env: { NODE_ENV: 'production' },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      })
      const out = []
      let size = 0
      let settled = false
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(value)
      }
      const timer = setTimeout(() => {
        proc.kill('SIGKILL')
        finish(resolve, { ok: false, code: 'parse_timeout', message: `Reading the workbook took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.` })
      }, timeoutMs)
      proc.stdout.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_OUTPUT_BYTES) {
          proc.kill('SIGKILL')
          finish(resolve, { ok: false, code: 'parse_too_large', message: 'The workbook produced more data than allowed and was stopped.' })
          return
        }
        out.push(chunk)
      })
      proc.on('error', (error) => finish(reject, error))
      proc.on('close', (code) => {
        if (settled) return
        try {
          // The answer is in the file the reader was given, not in the pipe (see readChild.js).
          const stat = fs.statSync(resultFile)
          if (stat.size > MAX_OUTPUT_BYTES) {
            finish(resolve, { ok: false, code: 'parse_too_large', message: 'The workbook produced more data than allowed and was stopped.' })
            return
          }
          finish(resolve, JSON.parse(fs.readFileSync(resultFile, 'utf8')))
        } catch {
          // No answer: the reader died (out of memory, killed). Say so, never expose its output.
          finish(resolve, { ok: false, code: 'parse_failed', message: `The workbook could not be read (the reader stopped, exit ${code}). It may be too large or damaged.` })
        }
      })
      proc.stdin.on('error', () => {})
      proc.stdin.end(JSON.stringify({ file, profile, today, resultFile }))
    })
  } finally {
    active -= 1
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
