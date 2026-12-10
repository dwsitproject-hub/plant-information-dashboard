/**
 * Shapes the UI renders and the future API returns.
 * Keep these stable. The Express backend should send this JSON
 * rather than the raw e-form columns.
 */

import type { SpecHit, SpecLimit } from './qualityView.ts'

export type OilFamily =
  | 'CPO'
  | 'RPO'
  | 'RPL'
  | 'RPS'
  | 'PFAD'
  | 'PMF'
  | 'OLEIN'
  | 'SLUDGE'
  | 'UNKNOWN'

export type StorageVerdict = 'pass' | 'quarantine' | 'spec-pending'
export type InboundVerdict = 'pass' | 'rejected' | 'spec-pending'
export type MassAvailability = 'known' | 'unavailable'

export interface SiteContext {
  companyName: string
  companyCode?: string | null
  siteName: string
  siteCode?: string | null
  timezone: string
}

export interface LabParameter {
  code: string
  label: string
  value: number | null
  unit: string
}

/** One test of a certificate with separate top and bottom samples (a workbook site). */
export interface LabSample {
  code: string
  label: string
  unit: string
  digits: number
  top: number | null
  bottom: number | null
  /** The only reading, when the test has no top/bottom split. */
  value: number | null
  /** Text such as a colour: kept as written. */
  text: string | null
}

export interface TankQuality {
  analysisDate: string | null
  ageDays: number | null
  retestRequired: boolean
  parameters: LabParameter[]
  /** Every test with its top and bottom sample, for sites that report them. Null otherwise. */
  samples?: LabSample[] | null
  storageVerdict: StorageVerdict
  /** From the API: the product's limits (Master > Commodities) and the ones this result breaks. */
  commodityId?: string | null
  limits?: SpecLimit[]
  breaches?: SpecHit[]
}

export interface TankLive {
  tankId: string
  productName: string
  oilFamily: OilFamily
  soundingLevelM: number | null
  temperatureC: number | null
  operationalStatus: string
  /** Calendar day of this farm snapshot. Null when the tank has no sounding day. */
  recordedOn: string | null
  /** Morning-round index of this reading. Null when the tank has no sounding. */
  readingRound: number | null
  /** Tank capacity from the stock report, in kilograms. */
  capacityKg: number | null
  /** Sounding quantity from the calibration table, in kilograms, to two decimal places. */
  quantityKg: number | null
  /** Capacity minus quantity, in kilograms. */
  emptySpaceKg: number | null
  /** Quantity minus bottom stock, in kilograms. */
  loadableKg: number | null
  totalMassTon: number | null
  massAvailability: MassAvailability
  /** Quantity divided by capacity. Null when either figure is unknown. */
  fillRatio: number | null
  quality: TankQuality | null
  /**
   * Only for a tank read by a gauge system. live is the reading just taken, round is a saved
   * daily round. A tank filled from logsheets leaves it out.
   */
  readingKind?: 'live' | 'round' | null
  /** When the gauge reading was taken. */
  readingAt?: string | null
  /** A gauge reading from before the last round time: that round's poll did not get through. */
  stale?: boolean
  /** The commodity card this gauged tank counts under. It follows the product the gauge assigns. */
  stockGroup?: string | null
  /** Max Tank Capacity the gauge reports, in litres. */
  capacityLitre?: number | null
  /** What the gauge says the tank is doing, such as In Operation or In Maintenance. */
  tankState?: string | null
}

export interface LogisticsVehicle {
  id: string
  mode: 'truck' | 'vessel'
  name: string
  commodity: string
  oilFamily: OilFamily
  direction: 'inbound' | 'outbound'
  targetLabel: string | null
  ffa: number | null
  moisture: number | null
  sampledOn: string | null
  remark: string | null
  detailLines: string[]
  verdict: InboundVerdict
  routingLocked: boolean
}

export interface SoundingPoint {
  /** 1-based morning round. The logsheet has no hourly series. */
  roundIndex: number
  /** Null when that round's calendar day cannot be read from the sheet. */
  recordedOn: string | null
  soundingLevelM: number | null
  temperatureC: number | null
  /** Sounding method, such as ISI LK or EMPTY. */
  operationalStatus: string
  /** Total mass in kilograms when a gauge system reported it. Stock then uses it directly. */
  massKg?: number | null
  /** Tank capacity in kilograms, when known. Used with the gauge mass for free space and level. */
  capacityKg?: number | null
  /**
   * Stock worked out by the API from this site's calibration. Present in api mode; when it is,
   * the browser uses it instead of its own bundled calibration tables.
   */
  quantityKg?: number | null
  emptySpaceKg?: number | null
  loadableKg?: number | null
  fillRatio?: number | null
  storageVerdict: StorageVerdict
}

export interface AnalyticsSummary {
  tankId: string | null
  averageLevelM: number | null
  averageTempC: number | null
  /** Throughput in tons. Null until movements carry a quantity. */
  throughputTon: number | null
  /**
   * Share of judged incoming-CPO results that passed.
   * Null while a storage spec would be required, or when no inbound result was judged.
   */
  approvalRate: number | null
  approvalScope: 'inbound-cpo' | null
}

export interface LabHistoryPoint {
  snapshotOn: string | null
  analysisDate: string | null
  parameters: LabParameter[]
  storageVerdict: StorageVerdict
}

export interface MovementTotal {
  commodity: string
  inbound: number
  outbound: number
  unknown: number
}

export interface SnapshotMeta {
  dataSource: 'local' | 'api'
  /** ISO date of the newest sounding day. */
  soundingAsOf: string | null
  /** Sounding days, oldest first. */
  soundingDates: string[]
  /** Report span, e.g. 2026-07-22 – 2026-10-19. */
  periodLabel: string | null
  /** Calendar days that carry a sounding, lab, or gate sample. */
  dataDates: string[]
  roundCount: number
  /** When a gauge system was last read for this site. Null for a site filled from logsheets. */
  liveAsOf?: string | null
  /** Whether any lab result exists for the site. When it does not, screens hide the lab area. */
  hasLabData?: boolean
}
