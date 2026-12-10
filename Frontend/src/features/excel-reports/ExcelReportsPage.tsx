import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, apiUrl } from '../../data/api.ts'
import { useActiveSite } from '../../data/ActiveSiteContext.tsx'
import { useAuth } from '../../data/AuthContext.tsx'
import { useLocale } from '../../i18n/LocaleContext.tsx'

interface Block {
  startColumn: string
  ignore: boolean
  sourceLabel: string | null
  tankCode: string | null
  aliases: string[]
  commodityId: string | null
}

interface Source {
  id: number
  name: string
  plantId: string
  enabled: boolean
  lastRunAt: string | null
  lastRunOk: boolean | null
  lastError: string | null
  summary: {
    layout: string
    quantitySource: 'atg' | 'manual' | null
    dateCell: string | null
    formCode: string | null
    sheet: string
    dateColumn: string
    commodityId: string | null
    unit: string
    loadFrom: string | null
    revisionWindowDays: number | null
    filePattern: string | null
    blocks: Block[]
  }
  profile: Record<string, unknown>
}

interface Change {
  tankCode: string
  recordedOn: string
  ageDays: number
  diffs: Array<{ metric: string; from: number | string | null; to: number | string }>
}

interface Warning {
  kind: string
  message: string
}

interface LatestQuality {
  code: string
  label: string
  kind: 'single' | 'sample' | 'text'
  value: number | null
  top: number | null
  bottom: number | null
  text: string | null
}

interface LatestTank {
  tankCode: string
  cargo: string
  section: string
  strKg: number
  gaugeKg: number | null
  quality: LatestQuality[]
}

interface Result {
  status: 'succeeded' | 'needs_confirmation' | 'nothing_to_load' | 'already_loaded' | 'rejected'
  applied?: boolean
  message?: string
  problems?: string[]
  runId?: number | string
  loadedAt?: string
  range?: { from: string | null; to: string | null }
  days?: number
  readings?: number
  tanksCreated?: string[]
  plan?: { counts: { new: number; unchanged: number; changed: number }; changed: Change[]; outsideWindow: number }
  warnings?: Warning[]
  warningCount?: number
  blockedByOtherSource?: number
  quantitySource?: 'atg' | 'manual'
  unmatched?: Array<{ code: string; cargo: string; days: number }>
  gaugeCompared?: { days: number; differing: number }
  latest?: { date: string; tanks: LatestTank[] }
  soundings?: number
  keptGauge?: number
  crossCheck?: Array<{ label: string; tankCode: string; date: string; stockSheetKg: number | null; dailyReportKg: number | null; same: boolean }>
  stats?: { textDateRows: number; droppedAfterCutoff: number; droppedBeforeLoadFrom: number }
}

interface Run {
  id: number
  fileName: string | null
  mode: string
  status: string
  rangeFrom: string | null
  rangeTo: string | null
  startedAt: string
  loadedBy: string | null
  readings: number | null
  message: string | null
}

const REASON: Record<string, string> = {
  not_xlsx: 'That file is not an .xlsx workbook.',
  file_required: 'Choose a workbook first.',
  source_disabled: 'This source is switched off.',
  only_administrator_can_change_profile: 'Only an Administrator can change the mapping.',
  plant_not_in_site: 'That plant does not belong to this site.',
  invalid_profile: 'The mapping is not valid.',
  forbidden: 'You do not have the right to do this.',
}

const METRIC_LABEL: Record<string, string> = { stock_kg: 'Stock kg', ffa: 'FFA %', moisture_impurities: 'M&I %' }

/** lab.ffa.bottom -> "FFA bottom"; lab.moisture_30cm.top -> "moisture 30cm top". The workbook's own header is shown elsewhere. */
const metricName = (metric: string) => {
  if (METRIC_LABEL[metric]) return METRIC_LABEL[metric]
  return metric.replace(/^lab\./, '').replace(/[._]/g, ' ').replace(/^(\w+)/, (w) => (w.length <= 4 ? w.toUpperCase() : w))
}

const n3 = (n: number | null | undefined) => (n == null ? '—' : String(Math.round(n * 1000) / 1000))

/** The tests of one tank as a small grid: test, top, bottom. A single value or text spans both sample columns. */
function QualityGrid({ tests }: { tests: LatestQuality[] }) {
  if (!tests.length) return <span className="admin-sub">—</span>
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'max-content max-content max-content', columnGap: 14, rowGap: 2, whiteSpace: 'nowrap' }}>
      <span />
      <span className="admin-sub">Top</span>
      <span className="admin-sub">Bottom</span>
      {tests.map((q) => (
        <Fragment key={q.code}>
          <span className="admin-sub">{q.label}</span>
          {q.kind === 'sample' ? (
            <>
              <span>{n3(q.top)}</span>
              <span>{n3(q.bottom)}</span>
            </>
          ) : q.kind === 'single' ? (
            <span style={{ gridColumn: '2 / 4' }}>{n3(q.value)}</span>
          ) : (
            <span className="admin-sub" style={{ gridColumn: '2 / 4' }}>{q.text}</span>
          )}
        </Fragment>
      ))}
    </div>
  )
}

const kg = (n: number | null | undefined) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'))
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')

/** The workbook goes as the request body, not as a form. The reply is JSON even when the file is rejected (422). */
async function send(path: string, file: File): Promise<{ status: number; body: Result & { error?: string; problems?: string[] } }> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    body: file,
  })
  const body = await response.json().catch(() => ({}))
  return { status: response.status, body }
}

export function ExcelReportsPage() {
  const { t } = useLocale()
  const { can, user } = useAuth()
  const { siteId, site } = useActiveSite()
  const canEdit = can('excel-reports', 'edit')
  const isAdmin = Boolean(user?.isAdministrator)

  const [sources, setSources] = useState<Source[] | null>(null)
  const [sourceId, setSourceId] = useState<number | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [force, setForce] = useState(false)
  const [quantity, setQuantity] = useState<'atg' | 'manual' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showProfile, setShowProfile] = useState(false)
  const [profileText, setProfileText] = useState('')
  const [plantId, setPlantId] = useState('')
  const [problems, setProblems] = useState<string[]>([])
  const input = useRef<HTMLInputElement>(null)

  const base = `/api/v1/sites/${siteId}/excel-reports`
  const source = sources?.find((s) => s.id === sourceId) ?? null

  const loadSources = useCallback(async () => {
    const list = await api<Source[]>(base)
    setSources(list)
    setSourceId((current) => (list.some((s) => s.id === current) ? current : (list[0]?.id ?? null)))
  }, [base])

  const loadRuns = useCallback(async () => {
    if (sourceId == null) return setRuns([])
    setRuns(await api<Run[]>(`${base}/${sourceId}/runs`))
  }, [base, sourceId])

  useEffect(() => {
    setSources(null)
    setResult(null)
    setFile(null)
    loadSources().catch((e) => setError(e instanceof ApiError ? (REASON[e.code] ?? e.code) : 'Request failed'))
  }, [loadSources])

  useEffect(() => {
    loadRuns().catch(() => setRuns([]))
  }, [loadRuns])

  useEffect(() => {
    if (source) {
      setProfileText(JSON.stringify(source.profile, null, 2))
      setPlantId(source.plantId)
    }
  }, [source])

  const reasonOf = (code?: string) => (code ? (REASON[code] ?? code) : 'Request failed')

  const isDaySheets = source?.summary.layout === 'daySheets'
  const quantityChoice = quantity ?? source?.summary.quantitySource ?? 'atg'

  const run = async (mode: 'preview' | 'apply', chosen: File | null = file, quantityOverride: 'atg' | 'manual' | null = null) => {
    if (!chosen || sourceId == null) return
    setBusy(mode)
    setError(null)
    setNotice(null)
    try {
      const chosenQuantity = quantityOverride ?? quantityChoice
      const quantityFlag = isDaySheets ? `quantity=${chosenQuantity}&` : ''
      const flags = mode === 'apply' ? `?${quantityFlag}${confirmed ? 'allowRevisions=1&' : ''}${force ? 'force=1' : ''}` : isDaySheets ? `?${quantityFlag}` : ''
      const { status, body } = await send(`${base}/${sourceId}/${mode}${flags}`, chosen)
      if (status >= 400 && status !== 422) {
        setError(reasonOf(body.error))
        return
      }
      setResult(body)
      if (mode === 'apply') {
        if (body.status === 'succeeded') {
          setNotice(`Loaded. Run #${body.runId}: ${body.readings} readings, ${body.range?.from} to ${body.range?.to}.`)
          setConfirmed(false)
          setForce(false)
        }
        await Promise.all([loadRuns(), loadSources()])
      }
    } catch {
      setError('Request failed')
    } finally {
      setBusy(null)
    }
  }

  const choose = (chosen: File | null) => {
    setFile(chosen)
    setResult(null)
    setConfirmed(false)
    setForce(false)
    setNotice(null)
    if (chosen) void run('preview', chosen)
  }

  const saveProfile = async () => {
    setError(null)
    setProblems([])
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(profileText) as Record<string, unknown>
    } catch {
      setError('The mapping is not valid JSON.')
      return
    }
    const response = await fetch(apiUrl(`${base}/profile`), {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: parsed, plantId }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(reasonOf(body.error))
      setProblems(Array.isArray(body.problems) ? body.problems : [])
      return
    }
    setNotice('Mapping saved.')
    await loadSources()
    setSourceId(body.id)
  }

  const needsConfirm = result?.status === 'needs_confirmation'
  const alreadyLoaded = result?.status === 'already_loaded'
  const canApply =
    canEdit && file != null && busy === null && result != null &&
    (result.status === 'succeeded' ? result.applied === false : needsConfirm ? confirmed : alreadyLoaded ? force : false)

  return (
    <div className="page">
      <header className="page-title-row">
        <h1 className="page-title">
          {t.excelReports}
          {site ? <span className="admin-sub admin-sub--inline">{site.name}</span> : null}
        </h1>
      </header>
      <p className="page-note">
        Load the daily stock workbook of a site that reports in Excel. Choose the file to see what would change.
        Nothing is saved until you press Apply.
      </p>
      {notice ? <p className="admin-notice" role="status">{notice}</p> : null}
      {error ? <p className="master-error" role="alert">{error}</p> : null}
      {problems.length ? <ul className="master-error">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}

      {sources && sources.length === 0 ? (
        <section className="master-panel">
          <h2>No source for this site</h2>
          <p className="admin-sub">An Administrator sets up the mapping (which sheet and columns hold the stock) before a workbook can be loaded.</p>
        </section>
      ) : null}

      {source ? (
        <section className="master-panel">
          <div className="admin-toolbar">
            <h2>{source.name}</h2>
            {sources && sources.length > 1 ? (
              <select className="admin-input" value={source.id} aria-label="Source" onChange={(e) => { setSourceId(Number(e.target.value)); setResult(null); setFile(null) }}>
                {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : null}
          </div>
          <p className="admin-sub">
            {isDaySheets
              ? `One sheet per day (form ${source.summary.formCode ?? '—'}), the date in ${source.summary.dateCell}. Tanks are matched to the plant by code; quality is read per section.`
              : `Sheet “${source.summary.sheet}”, dates in column ${source.summary.dateColumn}, stock in ${source.summary.unit}.`}
            {source.summary.loadFrom ? ` Loads from ${source.summary.loadFrom}.` : ' Loads every day in the file.'}
            {source.summary.filePattern ? ` Expected file: ${source.summary.filePattern}.` : ''}
            {' '}Last load: {source.lastRunAt ? `${when(source.lastRunAt)} — ${source.lastRunOk ? 'ok' : `failed: ${source.lastError ?? ''}`}` : 'none yet'}.
          </p>
          {isDaySheets ? null : <div className="master-table-wrap">
            <table className="master-table">
              <thead><tr><th>Columns from</th><th>Name in the workbook</th><th>Tank</th><th>Other names</th><th>Commodity</th></tr></thead>
              <tbody>
                {source.summary.blocks.map((b) => (
                  <tr key={b.startColumn}>
                    <td>{b.startColumn}</td>
                    <td>{b.ignore ? <span className="admin-sub">Not used</span> : b.sourceLabel}</td>
                    <td>{b.ignore ? '—' : b.tankCode}</td>
                    <td>{b.aliases.length ? b.aliases.join(', ') : '—'}</td>
                    <td>{b.ignore ? '—' : (b.commodityId ?? '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
        </section>
      ) : null}

      {source && canEdit ? (
        <section className="master-panel">
          <h2>Load a workbook</h2>
          {isDaySheets ? (
            <fieldset className="admin-toolbar__tools" style={{ border: 0, padding: 0 }}>
              <legend className="admin-sub">Stock quantity from</legend>
              {(['atg', 'manual'] as const).map((choice) => (
                <label key={choice}>
                  <input type="radio" name="quantity-source" checked={quantityChoice === choice} disabled={busy !== null}
                    onChange={() => { setQuantity(choice); setConfirmed(false); setForce(false); if (file) void run('preview', file, choice) }} />{' '}
                  {choice === 'atg' ? 'ATG (gauge)' : 'Manual (the STR quantity)'}
                </label>
              ))}
              <span className="admin-sub">
                The STR quantity is always kept. Manual also writes it as stock for days the gauge has no reading; the gauge is never overwritten.
              </span>
            </fieldset>
          ) : null}
          <div className="admin-toolbar__tools">
            <input ref={input} type="file" accept=".xlsx" className="admin-input" aria-label="Workbook"
              onChange={(e) => choose(e.target.files?.[0] ?? null)} disabled={busy !== null} />
            {busy === 'preview' ? <span className="admin-sub">Reading the workbook…</span> : null}
          </div>

          {result?.status === 'rejected' ? (
            <div role="alert">
              <p className="master-error">Rejected. {result.message}</p>
              {result.problems?.length ? <ul>{result.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
              <p className="admin-sub">Nothing was saved. If the sheet layout changed on purpose, ask an Administrator to update the mapping.</p>
            </div>
          ) : null}

          {result?.status === 'nothing_to_load' ? <p className="admin-sub">The workbook has no reported days in the range this source loads.</p> : null}
          {alreadyLoaded ? (
            <p className="admin-sub">
              This exact file was already loaded (run #{result?.runId}, {when(result?.loadedAt ?? null)}).{' '}
              <label><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Load it again anyway</label>
            </p>
          ) : null}

          {result && result.range && result.plan ? (
            <>
              <div className="prod-kpis">
                <div className="prod-kpi"><span className="prod-kpi__label">Days</span><span className="prod-kpi__value">{result.days}</span></div>
                <div className="prod-kpi"><span className="prod-kpi__label">Range</span><span className="prod-kpi__value">{result.range.from} to {result.range.to}</span></div>
                <div className="prod-kpi"><span className="prod-kpi__label">New</span><span className="prod-kpi__value">{result.plan.counts.new}</span></div>
                <div className="prod-kpi"><span className="prod-kpi__label">Unchanged</span><span className="prod-kpi__value">{result.plan.counts.unchanged}</span></div>
                <div className="prod-kpi"><span className="prod-kpi__label">Changed</span><span className="prod-kpi__value">{result.plan.counts.changed}</span></div>
              </div>
              {result.tanksCreated?.length ? <p className="admin-sub">New tanks will be created: {result.tanksCreated.join(', ')}.</p> : null}
              {result.gaugeCompared ? (
                <p className="admin-sub">
                  Stock quantity from {result.quantitySource === 'manual' ? 'the STR (manual)' : 'the gauge (ATG)'}.
                  {result.soundings != null ? ` ${result.soundings} stock reading(s) written, ${result.keptGauge ?? 0} kept from the gauge.` : ''}
                  {' '}STR and gauge both have a reading for {result.gaugeCompared.days} tank-day(s); {result.gaugeCompared.differing} differ by more than 2%.
                </p>
              ) : null}

              {result.latest?.tanks.length ? (
                <>
                  <h3>Latest day, {result.latest.date} ({result.latest.tanks.length} tanks matched)</h3>
                  <div className="master-table-wrap">
                    <table className="master-table">
                      <thead><tr><th>Tank</th><th>STR cargo</th><th>STR kg</th><th>Gauge kg</th><th>Difference</th><th>Quality</th></tr></thead>
                      <tbody>
                        {result.latest.tanks.map((t) => {
                          const diff = t.gaugeKg == null ? null : t.strKg - t.gaugeKg
                          return (
                            <tr key={t.tankCode}>
                              <td>{t.tankCode}</td>
                              <td>{t.cargo}</td>
                              <td>{kg(t.strKg)}</td>
                              <td>{kg(t.gaugeKg)}</td>
                              <td>{diff == null ? '—' : <span className={Math.abs(diff) > Math.max(1000, 0.02 * Math.max(t.strKg, t.gaugeKg ?? 0)) ? undefined : 'admin-sub'} style={Math.abs(diff) > Math.max(1000, 0.02 * Math.max(t.strKg, t.gaugeKg ?? 0)) ? { color: '#b42318', fontWeight: 600 } : undefined}>{diff > 0 ? '+' : ''}{kg(diff)}</span>}</td>
                              <td><QualityGrid tests={t.quality} /></td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
              {result.unmatched?.length ? (
                <details>
                  <summary className="admin-sub">{result.unmatched.length} row(s) in the STR have no tank in this plant and are skipped</summary>
                  <ul className="admin-sub">{result.unmatched.map((u) => <li key={u.code}>{u.code} ({u.cargo}), {u.days} day(s)</li>)}</ul>
                </details>
              ) : null}
              {result.blockedByOtherSource ? <p className="master-error">{result.blockedByOtherSource} reading(s) conflict with a row another source wrote and will be skipped.</p> : null}

              {result.crossCheck?.length ? (
                <>
                  <h3>Check against the daily report</h3>
                  <div className="master-table-wrap">
                    <table className="master-table">
                      <thead><tr><th>Tank</th><th>Date</th><th>Stock sheet kg</th><th>Daily report kg</th><th /></tr></thead>
                      <tbody>
                        {result.crossCheck.map((c) => (
                          <tr key={c.tankCode}>
                            <td>{c.tankCode}{c.label !== c.tankCode ? ` (${c.label})` : ''}</td>
                            <td>{c.date}</td>
                            <td>{kg(c.stockSheetKg)}</td>
                            <td>{kg(c.dailyReportKg)}</td>
                            <td><span className={c.same ? 'admin-badge admin-badge--on' : 'admin-badge'}>{c.same ? 'Match' : 'Differs'}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}

              {result.plan.changed.length ? (
                <>
                  <h3>Past values that would change</h3>
                  <div className="master-table-wrap">
                    <table className="master-table">
                      <thead><tr><th>Tank</th><th>Date</th><th>Value</th><th>Was</th><th>Becomes</th><th>Age (days)</th></tr></thead>
                      <tbody>
                        {result.plan.changed.flatMap((c) =>
                          c.diffs.map((d) => (
                            <tr key={`${c.tankCode}|${c.recordedOn}|${d.metric}`}>
                              <td>{c.tankCode}</td><td>{c.recordedOn}</td><td>{metricName(d.metric)}</td>
                              <td>{d.metric === 'stock_kg' && typeof d.from === 'number' ? kg(d.from) : (d.from ?? '—')}</td>
                              <td>{d.metric === 'stock_kg' && typeof d.to === 'number' ? kg(d.to) : d.to}</td>
                              <td>{c.ageDays}</td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                  {result.plan.changed.length >= 50 ? <p className="admin-sub">Showing the first 50 changes.</p> : null}
                </>
              ) : null}
              {needsConfirm ? (
                <p className="master-error">
                  {result.message}{' '}
                  <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I reviewed these changes and they are correct</label>
                </p>
              ) : null}
            </>
          ) : null}

          {result?.warnings?.length ? (
            <>
              <h3>Warnings ({result.warningCount ?? result.warnings.length})</h3>
              <ul className="admin-sub">{result.warnings.slice(0, 20).map((w, i) => <li key={`${w.kind}-${i}`}>{w.message}</li>)}</ul>
              {(result.warningCount ?? 0) > 20 ? <p className="admin-sub">…and {(result.warningCount ?? 0) - 20} more.</p> : null}
            </>
          ) : null}

          <div className="admin-toolbar__tools">
            <button type="button" className="btn btn--primary" disabled={!canApply} onClick={() => void run('apply')}>
              {busy === 'apply' ? 'Saving…' : 'Apply'}
            </button>
            <button type="button" className="btn btn--secondary" disabled={busy !== null || file == null} onClick={() => { setFile(null); setResult(null); if (input.current) input.current.value = '' }}>
              Clear
            </button>
          </div>
        </section>
      ) : null}

      {source ? (
        <section className="master-panel">
          <h2>Recent loads</h2>
          <div className="master-table-wrap">
            <table className="master-table">
              <thead><tr><th>Run</th><th>File</th><th>Status</th><th>Range</th><th>Readings</th><th>By</th><th>When</th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>#{r.id}</td>
                    <td>{r.fileName ?? '—'}</td>
                    <td><span className={r.status === 'succeeded' ? 'admin-badge admin-badge--on' : 'admin-badge'}>{r.status}</span>{r.message ? <span className="admin-sub"> {r.message}</span> : null}</td>
                    <td>{r.rangeFrom ? `${r.rangeFrom} to ${r.rangeTo}` : '—'}</td>
                    <td>{r.readings ?? '—'}</td>
                    <td>{r.loadedBy ?? r.mode}</td>
                    <td>{when(r.startedAt)}</td>
                  </tr>
                ))}
                {runs.length === 0 ? <tr><td colSpan={7} className="admin-sub">No loads yet.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {isAdmin && sources ? (
        <section className="master-panel">
          <div className="admin-toolbar">
            <h2>Mapping (Administrator)</h2>
            <button type="button" className="btn btn--secondary" onClick={() => setShowProfile((v) => !v)}>{showProfile ? 'Hide' : source ? 'Edit mapping' : 'Add mapping'}</button>
          </div>
          {showProfile ? (
            <>
              <p className="admin-sub">
                The mapping says which sheet, date column and tank column blocks to read. Changing it changes which cells become stock, so
                preview a real workbook after every change. The format is described in Docs/Plan/Excel-Report-Ingest.md.
              </p>
              <div className="admin-toolbar__tools">
                <input className="admin-input" placeholder="Plant id" value={plantId} onChange={(e) => setPlantId(e.target.value)} aria-label="Plant id" />
                <button type="button" className="btn btn--primary" onClick={() => void saveProfile()}>Save mapping</button>
              </div>
              <textarea className="admin-input" style={{ width: '100%', minHeight: 320, fontFamily: 'monospace' }} spellCheck={false}
                value={profileText} onChange={(e) => setProfileText(e.target.value)} aria-label="Mapping profile" />
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
