import {
  CONTRAST_MIN,
  CONTRAST_TEXT_MIN,
  compositeColorOver,
  contrastRatio,
  isHexColor,
} from './chartColorMath'
import { facetLayout, type FacetLayout } from './chartFacet'
import { chartDescription } from './chartFindings'
import { computeChartGeometry, type ChartDims, type ChartGeometry } from './chartLayout'
import { CHART_SURFACE } from './chartReview'
import type { ChartSpec, ChartType } from './chartSpec'
import {
  CHART_INK,
  CHART_MUTED_INK,
  DEFAULT_ACCESSIBLE_PALETTE_ID,
  type AccessiblePaletteId,
} from './chartTheme'
import type { DataTable } from './dataParse'

/**
 * Automated WCAG 2.2 accessibility audit, 1-click palette auto-fix, semantic
 * SVG `<title>`/`<desc>` enrichment, and ARIA HTML `<table>` data fallback.
 */

export type WcagRole = 'graphic' | 'text'

export interface WcagContrastCheck {
  id: string
  target: string
  role: WcagRole
  foreground: string
  background: string
  /** Measured WCAG 2.2 contrast ratio rounded to 2 decimal places. */
  ratio: number
  /** Required WCAG 2.2 AA threshold: 3.0 for graphical marks, 4.5 for text. */
  required: number
  /** WCAG 2.2 Success Criterion: 1.4.11 Non-text Contrast or 1.4.3 Contrast (Minimum). */
  criterion: '1.4.11' | '1.4.3'
  passes: boolean
  message: string
}

export interface WcagAuditReport {
  passes: boolean
  graphicPassed: boolean
  textPassed: boolean
  background: string
  paletteId: string
  checks: WcagContrastCheck[]
  issues: WcagContrastCheck[]
  recommendedPaletteId: AccessiblePaletteId
  altTitle: string
  altDescription: string
  summary: string
}

export interface AuditChartWcagOptions {
  background?: string | null
  dims?: ChartDims
  geometry?: ChartGeometry
  facets?: FacetLayout | null
  altDescription?: string
  /** Include "Table follows." in auto-generated alt descriptions (default true). */
  includeTableNotice?: boolean
}

const BAR_FORMS: ReadonlySet<ChartType> = new Set([
  'bar',
  'grouped-bar',
  'stacked-bar',
  'histogram',
  'horizontal-bar',
])

/**
 * Effective fill/stroke opacity drawn by `ChartCanvas` / `RadialFigure` for
 * each chart type so contrast is measured against the rendered pixel colour,
 * not an uncomposited opaque swatch.
 */
export function effectiveGraphicOpacity(type: ChartType): number {
  if (BAR_FORMS.has(type)) return 0.68
  if (type === 'bubble') return 0.55
  if (type === 'scatter') return 0.82
  if (type === 'lollipop') return 0.86
  if (type === 'area') return 0.9
  return 1
}

/**
 * Choose a high-contrast label ink (`#ffffff` or `CHART_INK`) for value labels
 * drawn inside a `stacked-bar` segment composited at 68% opacity over `surface`.
 */
export function stackedBarLabelInk(
  seriesColor: string,
  surface: string = CHART_SURFACE,
): string {
  const fg = isHexColor(seriesColor) ? seriesColor : CHART_INK
  const bg = isHexColor(surface) ? surface : CHART_SURFACE
  const segmentFill = compositeColorOver(fg, bg, 0.68)
  const whiteContrast = contrastRatio('#ffffff', segmentFill)
  const darkContrast = contrastRatio(CHART_INK, segmentFill)
  return whiteContrast >= darkContrast ? '#ffffff' : CHART_INK
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** Escape text for HTML/XML text nodes and double/single-quoted attributes. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Check WCAG 2.2 contrast ratio for a single foreground/background pair. */
export function checkWcagContrast(params: {
  id: string
  target: string
  role: WcagRole
  foreground: string
  background: string
  opacity?: number
}): WcagContrastCheck {
  const required =
    params.role === 'graphic' ? CONTRAST_MIN : CONTRAST_TEXT_MIN
  const criterion = params.role === 'graphic' ? '1.4.11' : '1.4.3'
  const rawFg = isHexColor(params.foreground) ? params.foreground : CHART_INK
  const bg = isHexColor(params.background) ? params.background : CHART_SURFACE
  const opacity = params.opacity ?? 1
  const fg = opacity < 1 ? compositeColorOver(rawFg, bg, opacity) : rawFg
  const rawRatio = contrastRatio(fg, bg)
  const ratio = round2(rawRatio)
  const passes = rawRatio >= required
  const kindLabel =
    params.role === 'graphic'
      ? opacity < 1
        ? `non-text mark (${Math.round(opacity * 100)}% opacity)`
        : 'non-text mark'
      : 'text label'
  const message = passes
    ? `${params.target} (${kindLabel}) passes WCAG 2.2 SC ${criterion} at ${ratio.toFixed(2)}:1 (≥ ${required.toFixed(1)}:1).`
    : `${params.target} (${kindLabel}) measures ${ratio.toFixed(2)}:1 against ${bg} — below WCAG 2.2 SC ${criterion} minimum of ${required.toFixed(1)}:1.`

  return {
    id: params.id,
    target: params.target,
    role: params.role,
    foreground: fg,
    background: bg,
    ratio,
    required,
    criterion,
    passes,
    message,
  }
}

function buildFacetAltDescription(
  facets: FacetLayout,
  spec: ChartSpec,
  includeTableNotice: boolean,
): string {
  const form = spec.chart.type.replace(/-/g, ' ')
  const title = spec.title.trim()
  const activePanels = facets.panels.filter(panel => !panel.geometry.empty)
  const parts: string[] = [
    `${form.charAt(0).toUpperCase()}${form.slice(1)} chart split into ${activePanels.length} ${activePanels.length === 1 ? 'panel' : 'panels'} by ${spec.chart.facet.column ?? 'group'}.`,
  ]
  if (title) parts.push(`${title}.`)
  const panelNames = activePanels.slice(0, 6).map(panel => panel.value)
  if (panelNames.length > 0) {
    parts.push(
      `Panels: ${panelNames.join(', ')}${activePanels.length > 6 ? `, and ${activePanels.length - 6} more` : ''}.`,
    )
  }
  if (includeTableNotice) parts.push('Table follows.')
  return parts.join(' ')
}

/**
 * Audit a chart against WCAG 2.2 contrast criteria:
 * - SC 1.4.11 (Non-text Contrast): >= 3.0:1 for every rendered series mark
 *   composited at its actual renderer opacity
 * - SC 1.4.3 (Contrast Minimum): >= 4.5:1 for title, axis/tick labels,
 *   direct series text labels, and stacked-bar interior value labels
 */
export function auditChartWcag(
  table: DataTable,
  spec: ChartSpec,
  options: AuditChartWcagOptions = {},
): WcagAuditReport {
  const background =
    options.background && isHexColor(options.background)
      ? options.background
      : CHART_SURFACE
  const dims: ChartDims = options.dims ?? { width: 900, height: 540 }
  const facets =
    options.facets !== undefined
      ? options.facets
      : facetLayout(table, spec, dims)
  const geometry = facets
    ? null
    : (options.geometry ?? computeChartGeometry(table, spec, dims))

  const checks: WcagContrastCheck[] = []

  // Core chart typography against chart background.
  checks.push(
    checkWcagContrast({
      id: 'text-title',
      target: 'Chart title',
      role: 'text',
      foreground: CHART_INK,
      background,
    }),
  )
  checks.push(
    checkWcagContrast({
      id: 'text-axes',
      target: 'Axis & tick labels',
      role: 'text',
      foreground: CHART_MUTED_INK,
      background,
    }),
  )

  const markOpacity = effectiveGraphicOpacity(spec.chart.type)
  const usesDirectSeriesLabels =
    !facets &&
    spec.chart.style.directLabels &&
    !BAR_FORMS.has(spec.chart.type) &&
    !(geometry?.radial) &&
    (spec.chart.presentation?.legend ?? 'auto') !== 'right'
  const isStackedBar = spec.chart.type === 'stacked-bar'

  const seriesEntries: Array<{ key: string; color: string }> = []
  if (facets) {
    const seen = new Set<string>()
    for (const panel of facets.panels) {
      if (panel.geometry.empty) continue
      const panelItems = panel.geometry.radial
        ? panel.geometry.radial.slices.map(slice => ({ key: slice.key, color: slice.color }))
        : panel.geometry.series.map(series => ({ key: series.key, color: series.color }))
      for (const item of panelItems) {
        const sig = `${item.key}\0${item.color}`
        if (seen.has(sig)) continue
        seen.add(sig)
        seriesEntries.push(item)
      }
    }
  } else if (geometry) {
    const items = geometry.radial
      ? geometry.radial.slices.map(slice => ({ key: slice.key, color: slice.color }))
      : geometry.series.map(series => ({ key: series.key, color: series.color }))
    seriesEntries.push(...items)
  }

  for (const [index, entry] of seriesEntries.entries()) {
    checks.push(
      checkWcagContrast({
        id: `graphic-series-${index}`,
        target: entry.key,
        role: 'graphic',
        foreground: entry.color,
        background,
        opacity: markOpacity,
      }),
    )
    if (usesDirectSeriesLabels) {
      checks.push(
        checkWcagContrast({
          id: `text-series-${index}`,
          target: `${entry.key} label`,
          role: 'text',
          foreground: entry.color,
          background,
        }),
      )
    }
    if (isStackedBar) {
      const segmentFill = compositeColorOver(
        isHexColor(entry.color) ? entry.color : CHART_INK,
        background,
        markOpacity,
      )
      checks.push(
        checkWcagContrast({
          id: `text-stacked-${index}`,
          target: `${entry.key} bar value`,
          role: 'text',
          foreground: stackedBarLabelInk(entry.color, background),
          background: segmentFill,
        }),
      )
    }
  }

  const noRenderedMarks = seriesEntries.length === 0
  const issues = checks.filter(check => !check.passes)
  const graphicPassed =
    !noRenderedMarks &&
    checks
      .filter(check => check.role === 'graphic')
      .every(check => check.passes)
  const textPassed = checks
    .filter(check => check.role === 'text')
    .every(check => check.passes)
  const passes = !noRenderedMarks && issues.length === 0

  const includeTableNotice = options.includeTableNotice !== false
  const altTitle = spec.title.trim() || 'PureChart figure'
  const rawAutoDesc = facets
    ? buildFacetAltDescription(facets, spec, includeTableNotice)
    : chartDescription(table, spec, geometry ?? undefined)
  const autoDesc = includeTableNotice
    ? rawAutoDesc
    : rawAutoDesc.replace(/\s*Table follows\.\s*$/, '').trim()
  const altDescription = options.altDescription?.trim() || autoDesc

  const summary = noRenderedMarks
    ? `No plotted marks or panels could be verified at ${dims.width} × ${dims.height} px.`
    : passes
      ? `Passes WCAG 2.2 AA (${checks.length} contrast checks cleared: ≥ 3.0:1 graphical, ≥ 4.5:1 text).`
      : `${issues.length} WCAG 2.2 contrast ${issues.length === 1 ? 'issue' : 'issues'} detected across ${seriesEntries.length} plotted series.`

  return {
    passes,
    graphicPassed,
    textPassed,
    background,
    paletteId: spec.chart.style.palette,
    checks,
    issues,
    recommendedPaletteId: DEFAULT_ACCESSIBLE_PALETTE_ID,
    altTitle,
    altDescription,
    summary,
  }
}

/**
 * 1-click WCAG auto-fix: switches the chart palette to a verified WCAG 2.2 AA
 * & color-blind-safe PureScience palette without touching data, encodings, or annotations.
 */
export function applyWcagPaletteAutoFix(
  spec: ChartSpec,
  paletteId: AccessiblePaletteId = DEFAULT_ACCESSIBLE_PALETTE_ID,
): ChartSpec {
  return {
    ...spec,
    chart: {
      ...spec.chart,
      style: {
        ...spec.chart.style,
        palette: paletteId,
      },
    },
  }
}

function findOpeningTagEnd(src: string, start: number): number {
  let quote: string | null = null
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i]!
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  return -1
}

function setSvgAttribute(openTag: string, name: string, value: string): string {
  const escaped = escapeHtml(value)
  const attrRe = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i')
  if (attrRe.test(openTag)) {
    return openTag.replace(attrRe, () => ` ${name}="${escaped}"`)
  }
  return openTag.replace(/>$/, () => ` ${name}="${escaped}">`)
}

function removeSvgAttribute(openTag: string, name: string): string {
  const attrRe = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi')
  return openTag.replace(attrRe, '')
}

/**
 * Ensure an exported `<svg>` carries semantic WCAG 2.2 accessibility metadata:
 * `role="img"`, `aria-labelledby="<titleId> <descId>"`, and XML-escaped
 * `<title id="...">` and `<desc id="...">` as the first children.
 */
export function injectAccessibleSvgSemantics(
  svgMarkup: string,
  meta: { title: string; description: string; idPrefix?: string },
): string {
  const withoutXml = svgMarkup.replace(/^<\?xml[^>]*\?>\s*/, '').trim()
  if (!withoutXml.startsWith('<svg')) return withoutXml
  const openEnd = findOpeningTagEnd(withoutXml, 4)
  if (openEnd === -1) return withoutXml

  const safePrefix = (meta.idPrefix ?? 'pc-svg').replace(/[^a-zA-Z0-9_-]/g, '') || 'pc-svg'
  const titleId = `${safePrefix}-title`
  const descId = `${safePrefix}-desc`

  let openTag = withoutXml.slice(0, openEnd + 1)
  openTag = removeSvgAttribute(openTag, 'aria-label')
  openTag = setSvgAttribute(openTag, 'role', 'img')
  openTag = setSvgAttribute(openTag, 'aria-labelledby', `${titleId} ${descId}`)

  const rest = withoutXml.slice(openEnd + 1)
  const semanticNodes = `<title id="${titleId}">${escapeHtml(meta.title)}</title><desc id="${descId}">${escapeHtml(meta.description)}</desc>`
  return `${openTag}${semanticNodes}${rest}`
}

function formatTableCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : ''
  }
  return String(value)
}

/**
 * Build a semantic, XSS-safe ARIA HTML `<table>` fallback representing the
 * chart's underlying table for screen readers and keyboard/low-vision users.
 */
export function buildAccessibleDataTableHtml(
  table: DataTable,
  spec: ChartSpec,
  options: { caption?: string; maxRows?: number } = {},
): string {
  const title = spec.title.trim() || 'Chart data'
  const caption = options.caption?.trim() || `${title} — underlying data table`
  const maxRows = options.maxRows ?? 500
  const columns = table.columns
  if (columns.length === 0) {
    return `<p class="pc-empty-table">No tabular data available.</p>`
  }

  const visibleRows = table.rows.slice(0, maxRows)
  const truncated = table.rows.length > maxRows

  const headCells = columns
    .map(col => `<th scope="col">${escapeHtml(col.name)}</th>`)
    .join('')

  const bodyRows = visibleRows
    .map(row => {
      const cells = columns
        .map((col, idx) => {
          const text = escapeHtml(formatTableCell(row[col.name]))
          if (idx === 0) return `<th scope="row">${text}</th>`
          const numClass = col.type === 'number' ? ' class="pc-num"' : ''
          return `<td${numClass}>${text}</td>`
        })
        .join('')
      return `<tr>${cells}</tr>`
    })
    .join('\n')

  const note = truncated
    ? `\n<p class="pc-table-note">Showing first ${visibleRows.length} of ${table.rows.length} rows.</p>`
    : ''

  return `<div class="pc-table-scroll" role="region" aria-label="${escapeHtml(caption)}" tabindex="0">
<table class="pc-data-table" aria-label="${escapeHtml(caption)}">
<caption>${escapeHtml(caption)}</caption>
<thead><tr>${headCells}</tr></thead>
<tbody>
${bodyRows}
</tbody>
</table>${note}
</div>`
}
