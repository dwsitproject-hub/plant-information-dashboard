---
name: dashboard-ui
description: >-
  Reuse the Plant Information Dashboard table, dialog, and chart patterns from
  the Tank & Stock Dashboard. Use when adding or changing a page, table, sort,
  filter, card view, modal, dialog, or chart in this repo, including Quality
  Control and Daily Production.
---

# Dashboard UI patterns

New screens use the Tank & Stock Dashboard. Do not add a component library or a second stylesheet. Styles stay in `Frontend/src/styles/tokens.css`, `shell.css`, and `dashboard.css`. Labels go in `Frontend/src/i18n/messages.ts` in English and Indonesian.

## Page

Follow `Frontend/src/features/live-ops/LiveOpsPage.tsx`.

- Class `page page--prod page--ops`.
- Header: title, site pill, snapshot date, `DateRangeFilter`.
- Four `prod-kpi` figures. A missing figure is `-`, not zero.
- A group summary uses the `commodity-stock` row from `CommodityStock.tsx`: name, track, share, figure.
- The roster section has a `view-toggle` (table, then cards) and a filter built like `CommodityFilter.tsx`.

## Table

Follow `Frontend/src/features/live-ops/TankTable.tsx`.

- Class `prod-table`.
- First click sorts ascending. The second click sorts descending.
- Empty values sort last in both directions.
- Set `aria-sort` on the header.
- A number that opens history is a `button.qty-link`.

## Dialog

Follow `Frontend/src/features/live-ops/QuantityHistoryDialog.tsx`.

- `<dialog class="stock-dialog qty-dialog">`, opened with `showModal`.
- Heading, then the date range.
- `qty-stats` for the summary numbers.
- Close with `btn btn--secondary`.
- Handle the dialog `close` event.

## Chart

Follow `QuantityChart` in that same dialog. Use Recharts.

- `ResponsiveContainer` and `LineChart` inside `chart-frame`.
- `CartesianGrid` stroke `#E0E0E0`, `vertical={false}`.
- Primary line stroke `#114C5A`, width 2. A second series uses `#10B981`, as in `Frontend/src/features/ops-analytics/QualityChart.tsx`.
- `connectNulls={false}`. `isAnimationActive={false}`.
- Tick font size 11. Name the metric and the unit in the axis or the heading.
- A daily low–high spread is one shaded `Area` band on a `ComposedChart`, not two lines. See `DailyQualityChart` in `Frontend/src/features/qc/RefineryHistoryDialog.tsx`.
- Two contract limits on one sample use `ContractScatter` in `Frontend/src/features/qc/qcCharts.tsx` (FFA against M&I, the accepted box shaded).

## Quality results

Quality Control pieces live in `Frontend/src/features/qc/qcVisual.tsx`.

- Colour means status only: red over a printed limit, amber watch or retest, green pass against a printed limit, grey no spec. A product is a neutral `ProductPill`, never a colour.
- Show product and place before the number (`Identity`).
- Format lab values with `formatParam` / `useParam` from `qcChrome.tsx`, so decimals are fixed per parameter.
- Where no limit is configured, compare with the same product's range (`Bullet` in range mode). Never show pass or fail there.
