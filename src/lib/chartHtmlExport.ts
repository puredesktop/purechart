import { FACET_PANEL_TITLE_HEIGHT, facetLayout } from './chartFacet'
import { computeChartGeometry, type ChartDims, type ChartGeometry } from './chartLayout'
import { formatChartNumber } from './chartPresentation'
import { DEFAULT_RENDER_SIZE, renderChartSvg, sanitizeSvgColor } from './chartRender'
import type { ChartSpec } from './chartSpec'
import { CHART_SURFACE } from './chartReview'
import type { FigurePalette } from './chartFigures'
import {
  auditChartWcag,
  buildAccessibleDataTableHtml,
  escapeHtml,
  injectAccessibleSvgSemantics,
  type WcagAuditReport,
} from './chartWcag'
import type { DataTable } from './dataParse'

/**
 * Zero-CDN responsive interactive HTML + SVG export.
 *
 * Produces a 100% self-contained interactive bundle (standalone HTML file AND
 * embeddable `<section>` snippet) with:
 * - Zero external scripts, zero external stylesheets, zero CDN/font URLs
 * - Responsive `viewBox` SVG scaling with scoped CSS and unique per-export IDs
 * - Separate accessibility subtrees: named `<svg role="img">` + sibling
 *   focusable `<svg class="pc-hit-overlay">` interactive data points
 * - Safely escaped inline vanilla JS hover/focus tooltips (zero `innerHTML`)
 * - Roving-tabindex keyboard navigation across data points (Arrow/Home/End/Esc)
 * - Series highlight toggles that visually isolate marks, WCAG 2.2 metadata,
 *   accessible ARIA HTML `<table>` data fallback & `@media print` rules
 */

export interface InteractiveHtmlExportOptions {
  width?: number
  height?: number
  background?: string | null
  palette?: FigurePalette
  altDescription?: string
  includeDataTable?: boolean
  embedId?: string
}

export interface InteractivePointPayload {
  idx: number
  series: string
  color: string
  xLabel: string
  value: number
  formattedValue: string
  cx: number
  cy: number
  panel?: string
  name?: string
  detail?: string
  kind: 'point' | 'bar' | 'slice'
  /** Rendered bubble radius (when chart type is `bubble`). */
  r?: number
  rect?: { x: number; y: number; width: number; height: number }
  slice?: { path: string; cx: number; cy: number }
}

export interface InteractiveHtmlExportResult {
  /** Full standalone `<!DOCTYPE html>` document for 1-click `.html` download. */
  html: string
  /** Self-contained `<section>` embed snippet (scoped CSS + inline JS, zero CDN). */
  embedSnippet: string
  wcag: WcagAuditReport
  pointCount: number
  seriesCount: number
  width: number
  height: number
  warnings: string[]
  message: string | null
}

export interface InteractiveGeometrySummary {
  pointCount: number
  seriesCount: number
  message: string | null
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function formatNumericValue(value: number, spec: ChartSpec): string {
  const { format, unit } = spec.chart.axes.y
  let formatted: string
  if (format === 'plain') {
    if (!Number.isFinite(value)) {
      formatted = ''
    } else if (Number.isInteger(value)) {
      formatted = String(value)
    } else if (Math.abs(value) > 0 && Math.abs(value) < 0.01) {
      formatted = String(value)
    } else {
      formatted = value.toLocaleString('en-US', { maximumFractionDigits: 4 })
    }
  } else {
    formatted = formatChartNumber(value, format)
  }
  return unit ? `${formatted} ${unit}` : formatted
}

function isPointInsidePlot(
  geometry: ChartGeometry,
  cx: number,
  cy: number,
  tolerance: number,
): boolean {
  const { plot } = geometry
  return (
    Number.isFinite(cx) &&
    Number.isFinite(cy) &&
    cx >= plot.left - tolerance &&
    cx <= plot.right + tolerance &&
    cy >= plot.top - tolerance &&
    cy <= plot.bottom + tolerance
  )
}

function isBarInsidePlot(
  geometry: ChartGeometry,
  bar: { x: number; y: number; width: number; height: number },
): boolean {
  const { plot } = geometry
  return (
    bar.x + bar.width >= plot.left - 1 &&
    bar.x <= plot.right + 1 &&
    bar.y + bar.height >= plot.top - 1 &&
    bar.y <= plot.bottom + 1
  )
}

function collectGeometryPoints(
  geometry: ChartGeometry,
  spec: ChartSpec,
  offsetX: number,
  offsetY: number,
  panelName: string | undefined,
  pointsOut: InteractivePointPayload[],
): void {
  if (geometry.empty) return

  if (geometry.radial) {
    const { cx, cy, slices } = geometry.radial
    for (let i = 0; i < slices.length; i += 1) {
      const slice = slices[i]!
      const pct = `${(slice.share * 100).toFixed(slice.share < 0.1 ? 1 : 0)}%`
      const insidePt = geometry.series[i]?.points[0]
      const anchorX =
        offsetX + (insidePt && Number.isFinite(insidePt.cx) ? insidePt.cx : cx)
      const anchorY =
        offsetY + (insidePt && Number.isFinite(insidePt.cy) ? insidePt.cy : cy)
      pointsOut.push({
        idx: pointsOut.length,
        series: slice.key,
        color: sanitizeSvgColor(slice.color, '#00735c'),
        xLabel: slice.key,
        value: slice.value,
        formattedValue: formatNumericValue(slice.value, spec),
        cx: Math.round(anchorX * 10) / 10,
        cy: Math.round(anchorY * 10) / 10,
        ...(panelName ? { panel: panelName } : {}),
        detail: `${pct} of total`,
        kind: 'slice',
        slice: {
          path: slice.path,
          cx: Math.round((offsetX + cx) * 10) / 10,
          cy: Math.round((offsetY + cy) * 10) / 10,
        },
      })
    }
    return
  }

  const isBubble = spec.chart.type === 'bubble'
  const hasExplicitBounds =
    spec.chart.axes.x.min != null ||
    spec.chart.axes.x.max != null ||
    spec.chart.axes.y.min != null ||
    spec.chart.axes.y.max != null
  const pointTolerance = hasExplicitBounds ? 1 : 2

  for (const series of geometry.series) {
    const safeColor = sanitizeSvgColor(series.color, '#00735c')
    if (series.bars.length > 0) {
      for (let i = 0; i < series.bars.length; i += 1) {
        const bar = series.bars[i]!
        if (!isBarInsidePlot(geometry, bar)) continue
        const pt = series.points[i]
        const xLabel = pt?.xLabel ?? String(i + 1)
        const clippedX = Math.max(geometry.plot.left, bar.x)
        const clippedY = Math.max(geometry.plot.top, bar.y)
        const clippedRight = Math.min(geometry.plot.right, bar.x + bar.width)
        const clippedBottom = Math.min(geometry.plot.bottom, bar.y + bar.height)
        const clippedW = Math.max(4, clippedRight - clippedX)
        const clippedH = Math.max(4, clippedBottom - clippedY)
        const cx = offsetX + clippedX + clippedW / 2
        const cy = offsetY + clippedY + clippedH / 2
        pointsOut.push({
          idx: pointsOut.length,
          series: series.key,
          color: safeColor,
          xLabel,
          value: bar.value,
          formattedValue: formatNumericValue(bar.value, spec),
          cx: Math.round(cx * 10) / 10,
          cy: Math.round(cy * 10) / 10,
          ...(panelName ? { panel: panelName } : {}),
          kind: 'bar',
          rect: {
            x: Math.round((offsetX + clippedX) * 10) / 10,
            y: Math.round((offsetY + clippedY) * 10) / 10,
            width: Math.round(clippedW * 10) / 10,
            height: Math.round(clippedH * 10) / 10,
          },
        })
      }
      continue
    }

    // Match ChartCanvas bubble paint order (largest first) so smaller bubbles
    // sit above larger ones in the hit overlay and remain hoverable.
    const orderedPoints = isBubble
      ? [...series.points].sort((a, b) => (b.r ?? 0) - (a.r ?? 0))
      : series.points

    for (const pt of orderedPoints) {
      if (!isPointInsidePlot(geometry, pt.cx, pt.cy, pointTolerance)) continue
      const sizeDetail =
        isBubble && geometry.sizeKey && pt.size !== undefined
          ? `${geometry.sizeKey.column}: ${pt.size}`
          : undefined
      const renderedRadius =
        isBubble && Number.isFinite(pt.r)
          ? Math.max(3, Math.round((pt.r as number) * 10) / 10)
          : undefined
      pointsOut.push({
        idx: pointsOut.length,
        series: series.key,
        color: safeColor,
        xLabel: pt.xLabel,
        value: pt.value,
        formattedValue: formatNumericValue(pt.value, spec),
        cx: Math.round((offsetX + pt.cx) * 10) / 10,
        cy: Math.round((offsetY + pt.cy) * 10) / 10,
        ...(panelName ? { panel: panelName } : {}),
        ...(pt.name ? { name: pt.name } : {}),
        ...(sizeDetail ? { detail: sizeDetail } : {}),
        ...(renderedRadius !== undefined ? { r: renderedRadius } : {}),
        kind: 'point',
      })
    }
  }
}

/**
 * Lightweight count of visible interactive points & unique series for
 * ExportPanel metadata without serializing the full HTML document on every render.
 */
export function summarizeInteractiveGeometry(
  table: DataTable,
  spec: ChartSpec,
  dims: ChartDims = DEFAULT_RENDER_SIZE,
): InteractiveGeometrySummary {
  const facets = facetLayout(table, spec, dims)
  const points: InteractivePointPayload[] = []
  if (facets) {
    const activePanels = facets.panels.filter(panel => !panel.geometry.empty)
    if (facets.message || activePanels.length === 0) {
      return {
        pointCount: 0,
        seriesCount: 0,
        message: facets.message ?? 'No panels to plot.',
      }
    }
    for (const panel of activePanels) {
      collectGeometryPoints(
        panel.geometry,
        spec,
        panel.frame.x,
        panel.frame.y + FACET_PANEL_TITLE_HEIGHT,
        panel.value,
        points,
      )
    }
  } else {
    const geometry = computeChartGeometry(table, spec, dims)
    if (geometry.empty) {
      return { pointCount: 0, seriesCount: 0, message: geometry.message }
    }
    collectGeometryPoints(geometry, spec, 0, 0, undefined, points)
  }

  const seriesKeys = new Set(points.map(pt => pt.series))
  return {
    pointCount: points.length,
    seriesCount: seriesKeys.size,
    message: null,
  }
}

/**
 * Build the sibling interactive overlay `<svg>` holding focusable point/bar/slice
 * controls so they live in a separate accessibility subtree from the `<svg role="img">`
 * chart image (preventing screen readers from flattening the controls).
 */
function buildHitOverlaySvg(
  points: readonly InteractivePointPayload[],
  width: number,
  height: number,
): string {
  if (points.length === 0) return ''
  const nodes = points.map((pt, index) => {
    const labelParts = [
      pt.panel ? `${pt.panel}` : '',
      pt.name ? `${pt.name}` : '',
      pt.series,
      pt.xLabel && pt.xLabel !== pt.series ? pt.xLabel : '',
      pt.formattedValue,
      pt.detail ?? '',
    ].filter(Boolean)
    const ariaLabel = escapeHtml(labelParts.join(', '))
    const tabIndex = index === 0 ? '0' : '-1'
    const safeSeries = escapeHtml(pt.series)
    if (pt.kind === 'slice' && pt.slice) {
      return `<path class="pc-hit" data-pc-idx="${pt.idx}" data-pc-series="${safeSeries}" d="${escapeHtml(pt.slice.path)}" transform="translate(${pt.slice.cx}, ${pt.slice.cy})" fill="transparent" tabindex="${tabIndex}" role="button" aria-label="${ariaLabel}" />`
    }
    if (pt.kind === 'bar' && pt.rect) {
      return `<rect class="pc-hit" data-pc-idx="${pt.idx}" data-pc-series="${safeSeries}" x="${pt.rect.x}" y="${pt.rect.y}" width="${pt.rect.width}" height="${pt.rect.height}" fill="transparent" tabindex="${tabIndex}" role="button" aria-label="${ariaLabel}" />`
    }
    const radius = pt.r !== undefined ? pt.r : 12
    return `<circle class="pc-hit" data-pc-idx="${pt.idx}" data-pc-series="${safeSeries}" cx="${pt.cx}" cy="${pt.cy}" r="${radius}" fill="transparent" tabindex="${tabIndex}" role="button" aria-label="${ariaLabel}" />`
  })
  return `<svg class="pc-hit-overlay" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="group" aria-label="Interactive chart data points">${nodes.join('')}<circle class="pc-active-ring" cx="-100" cy="-100" r="6" fill="none" stroke="#1c1a17" stroke-width="2.5" opacity="0" pointer-events="none" /></svg>`
}

/**
 * Scope internal SVG IDs (`clipPath`, `filter`, etc.) to `embedId` so multiple
 * independently exported charts embedded on the same host page never collide.
 */
function scopeInternalSvgIds(svgMarkup: string, embedId: string): string {
  const idMap = new Map<string, string>()
  const prefix = `${embedId}-`
  const titleId = `${embedId}-title`
  const descId = `${embedId}-desc`

  let out = svgMarkup.replace(/\sid="([^"]+)"/g, (full, rawId: string) => {
    if (rawId === titleId || rawId === descId || rawId.startsWith(prefix)) {
      return full
    }
    const scoped = `${prefix}${rawId}`
    idMap.set(rawId, scoped)
    return ` id="${scoped}"`
  })

  if (idMap.size === 0) return out

  out = out.replace(/url\(#([^)]+)\)/g, (full, refId: string) => {
    const mapped = idMap.get(refId)
    return mapped ? `url(#${mapped})` : full
  })
  out = out.replace(/(\b(?:xlink:)?href=")#([^"]+)"/g, (full, attr: string, refId: string) => {
    const mapped = idMap.get(refId)
    return mapped ? `${attr}#${mapped}"` : full
  })
  return out
}

function makeResponsiveSvg(
  svgMarkup: string,
  width: number,
  height: number,
  embedId: string,
): string {
  const openEnd = svgMarkup.indexOf('>')
  if (!svgMarkup.startsWith('<svg') || openEnd === -1) return svgMarkup
  let openTag = svgMarkup.slice(0, openEnd + 1)
  // Remove fixed pixel width/height and unused xlink namespace; enforce responsive viewBox
  openTag = openTag
    .replace(/\swidth="[^"]*"/i, '')
    .replace(/\sheight="[^"]*"/i, '')
    .replace(/\sxmlns:xlink="[^"]*"/i, '')
    .replace(/\sstyle="[^"]*"/i, '')
    .replace(/\stabindex="[^"]*"/i, '')
  if (!/\sviewBox=/i.test(openTag)) {
    openTag = openTag.replace(/>$/, () => ` viewBox="0 0 ${width} ${height}">`)
  }
  if (!/\spreserveAspectRatio=/i.test(openTag)) {
    openTag = openTag.replace(/>$/, () => ' preserveAspectRatio="xMidYMid meet">')
  }
  if (!/\sclass=/i.test(openTag)) {
    openTag = openTag.replace(/>$/, () => ' class="pc-svg">')
  }
  // Strip unqualified `text { font-family: ... }` `<style>` block emitted by
  // renderChartSvg so inline SVG CSS never leaks onto unrelated host-page SVGs.
  const rest = svgMarkup
    .slice(openEnd + 1)
    .replace(/<style>\s*text\s*\{\s*font-family:[^<]*\}\s*<\/style>/i, '')

  return scopeInternalSvgIds(`${openTag}${rest}`, embedId)
}

/**
 * Font stack: inherits PureSans/PureSerif's --platform-typography-font-family when embedded in a
 * PureScience page, otherwise a locally installed PureSans or the system UI face. No font URLs.
 */
const EMBED_FONT_STACK =
  'var(--platform-typography-font-family,"PureSans",system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif)'

/**
 * Scoped to the embed's id so it never leaks into (or is restyled by) a host page. The figure
 * always sits on light paper (#fcfcfb) regardless of the host's theme, by design.
 */
function buildScopedStyles(scopeSel: string): string {
  const s = scopeSel
  return [
    `${s}{--pc-bg:#fcfcfb;--pc-surface:#ffffff;--pc-panel:#f6f7f8;--pc-border:#c8ccd2;--pc-fence:#e2e5e8;--pc-strong:#8d939b;--pc-ink:#14171a;--pc-muted:#474c54;--pc-accent:#00735c;--pc-focus:#0b5cad;color-scheme:light;box-sizing:border-box;width:100%;max-width:100%;min-width:0;margin:0 auto;padding:16px;border:1px solid var(--pc-border);border-radius:0;background:var(--pc-surface);color:var(--pc-ink);font-family:${EMBED_FONT_STACK};font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:optimizeLegibility;-webkit-text-size-adjust:100%;text-size-adjust:100%;overflow-wrap:anywhere;}`,
    `${s} *,${s} *::before,${s} *::after{box-sizing:border-box;}`,
    // Stage & SVG (scoped text font-family + sibling interactive overlay)
    `${s} .pc-stage{position:relative;width:100%;max-width:100%;min-width:0;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:0;overflow:hidden;}`,
    `${s} .pc-svg{display:block;width:100%;height:auto;max-width:100%;}`,
    `${s} .pc-svg text{font-family:${EMBED_FONT_STACK};}`,
    `${s} .pc-hit-overlay{position:absolute;inset:0;display:block;width:100%;height:100%;overflow:visible;}`,
    `${s} .pc-hit{cursor:pointer;outline:none;}`,
    `${s} .pc-hit:focus-visible{stroke:var(--pc-focus);stroke-width:2.5;stroke-dasharray:4 2;fill:rgba(11,92,173,0.12);}`,
    // Tooltip: a crisp hairline card with a light lift, never wider than the stage.
    `${s} .pc-tooltip{position:absolute;z-index:20;pointer-events:none;min-width:150px;max-width:min(260px,calc(100% - 16px));padding:7px 10px;border:1px solid var(--pc-ink);border-radius:0;background:var(--pc-surface);color:var(--pc-ink);box-shadow:0 2px 8px rgba(0,0,0,0.12);font-size:12.5px;line-height:1.35;opacity:0;transform:translateY(2px);transition:opacity 0.1s ease,transform 0.1s ease;}`,
    `${s} .pc-tooltip[data-open="true"]{opacity:1;transform:none;}`,
    `${s} .pc-tt-head{display:flex;align-items:center;gap:6px;min-width:0;font-weight:600;margin-bottom:2px;}`,
    `${s} .pc-tt-swatch{display:inline-block;width:9px;height:9px;border-radius:0;flex:none;box-shadow:inset 0 0 0 1px rgba(0,0,0,0.18);}`,
    `${s} .pc-tt-meta{color:var(--pc-muted);font-variant-numeric:tabular-nums;}`,
    `${s} .pc-tt-val{font-weight:600;font-variant-numeric:tabular-nums;margin-top:2px;}`,
    // Toolbar & series filter: square chips, the pressed one outlined in ink.
    `${s} .pc-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;min-width:0;margin-top:10px;}`,
    `${s} .pc-series-bar{display:flex;flex-wrap:wrap;gap:4px;min-width:0;}`,
    `${s} .pc-series-btn{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;min-height:30px;padding:4px 10px;border:1px solid var(--pc-border);border-radius:0;background:var(--pc-surface);color:var(--pc-ink);font:inherit;font-size:12.5px;font-weight:500;line-height:1.25;text-align:left;cursor:pointer;transition:background 0.1s ease,border-color 0.1s ease;}`,
    `${s} .pc-series-btn:hover{background:var(--pc-panel);border-color:var(--pc-strong);}`,
    `${s} .pc-series-btn[aria-pressed="true"]{border-color:var(--pc-ink);background:var(--pc-panel);box-shadow:inset 0 0 0 1px var(--pc-ink);font-weight:600;}`,
    `${s} .pc-series-btn:focus-visible{outline:2px solid var(--pc-focus);outline-offset:2px;}`,
    `${s} .pc-hint{margin:0;color:var(--pc-muted);font-size:12px;font-variant-numeric:tabular-nums;}`,
    `${s} .pc-caption{margin:10px 0 0;color:var(--pc-muted);font-size:13px;line-height:1.5;}`,
    // Accessible data table
    `${s} .pc-table-details{margin-top:12px;border-top:1px solid var(--pc-fence);padding-top:10px;}`,
    `${s} .pc-table-details>summary{cursor:pointer;min-height:28px;padding:4px 0;font-size:12.5px;font-weight:600;color:var(--pc-ink);font-variant-numeric:tabular-nums;list-style:disclosure-closed;}`,
    `${s} .pc-table-details[open]>summary{list-style:disclosure-open;margin-bottom:6px;}`,
    `${s} .pc-table-details>summary:focus-visible{outline:2px solid var(--pc-focus);outline-offset:2px;}`,
    `${s} .pc-table-scroll{width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--pc-fence);}`,
    `${s} .pc-data-table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums;}`,
    `${s} .pc-data-table caption{text-align:left;font-weight:600;color:var(--pc-muted);padding:4px 0 6px;}`,
    `${s} .pc-data-table th,${s} .pc-data-table td{padding:6px 10px;border-bottom:1px solid var(--pc-fence);text-align:left;vertical-align:top;}`,
    `${s} .pc-data-table thead th{background:var(--pc-panel);border-bottom-color:var(--pc-border);font-weight:600;white-space:nowrap;}`,
    `${s} .pc-data-table tbody tr:nth-child(even)>*{background:rgba(0,0,0,0.02);}`,
    `${s} .pc-data-table td.pc-num{text-align:right;white-space:nowrap;}`,
    `${s} .pc-table-note{margin:6px 0 0;font-size:12px;color:var(--pc-muted);}`,
    `${s} .pc-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}`,
    // ≤640px: tighter frame, stacked toolbar, 44px touch targets.
    `@media (max-width:640px){${s}{padding:12px;font-size:13.5px;}${s} .pc-toolbar{flex-direction:column;align-items:stretch;}${s} .pc-series-btn{min-height:44px;}${s} .pc-table-details>summary{display:flex;align-items:center;min-height:44px;list-style:none;}${s} .pc-table-details>summary::-webkit-details-marker{display:none;}${s} .pc-table-details>summary::before{content:"\\25B8";flex:none;width:14px;font-size:11px;}${s} .pc-table-details[open]>summary::before{content:"\\25BE";}${s} .pc-tooltip{max-width:min(220px,calc(100% - 12px));font-size:12px;}${s} .pc-data-table{font-size:12px;}${s} .pc-data-table th,${s} .pc-data-table td{padding:6px 8px;}}`,
    // ≤390px: edge-to-edge, series filter as an even two-column grid.
    `@media (max-width:390px){${s}{padding:10px 8px;border-left:0;border-right:0;}${s} .pc-series-bar{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}${s} .pc-series-btn{width:100%;}${s} .pc-hint{font-size:11.5px;}${s} .pc-caption{font-size:12.5px;}}`,
    `@media (prefers-reduced-motion:reduce){${s} .pc-tooltip,${s} .pc-series-btn{transition:none;}}`,
    // Print: ink on white, no interactive chrome; the data table prints open where supported.
    `@media print{${s}{border:0;padding:0;background:#ffffff;color:#000000;font-size:11pt;-webkit-print-color-adjust:exact;print-color-adjust:exact;}${s} .pc-stage{border:0.5pt solid #000000;background:#ffffff;break-inside:avoid;page-break-inside:avoid;}${s} .pc-tooltip,${s} .pc-toolbar,${s} .pc-active-ring,${s} .pc-hit-overlay{display:none!important;}${s} .pc-caption{color:#000000;break-before:avoid;page-break-before:avoid;}${s} .pc-table-details{border-top:0.5pt solid #000000;}${s} .pc-table-details>summary{display:none;}${s} .pc-table-details::details-content{content-visibility:visible;display:block;}${s} .pc-table-scroll{overflow:visible;border:0;}${s} .pc-data-table{font-size:9.5pt;}${s} .pc-data-table thead{display:table-header-group;}${s} .pc-data-table tr{break-inside:avoid;page-break-inside:avoid;}${s} .pc-data-table thead th,${s} .pc-data-table tbody tr:nth-child(even)>*{background:#ffffff;}${s} .pc-data-table th,${s} .pc-data-table td{border-color:#444444;color:#000000;}}`,
  ].join('\n')
}

function buildInteractiveScript(embedId: string): string {
  const safeId = embedId.replace(/[^a-zA-Z0-9_-]/g, '')
  return `(function(){
  var root = document.getElementById(${safeJsonForScript(safeId)});
  if (!root) return;
  var dataEl = root.querySelector('script[type="application/json"]');
  if (!dataEl) return;
  var payload;
  try { payload = JSON.parse(dataEl.textContent || '{}'); } catch (e) { return; }
  var points = Array.isArray(payload.points) ? payload.points : [];
  var chartSvg = root.querySelector('svg.pc-svg');
  var overlaySvg = root.querySelector('svg.pc-hit-overlay');
  var stage = root.querySelector('.pc-stage');
  var tooltip = root.querySelector('.pc-tooltip');
  var live = root.querySelector('.pc-live');
  var ring = overlaySvg ? overlaySvg.querySelector('.pc-active-ring') : null;
  var hits = overlaySvg ? Array.prototype.slice.call(overlaySvg.querySelectorAll('.pc-hit')) : [];
  var marks = chartSvg ? Array.prototype.slice.call(chartSvg.querySelectorAll('[data-pc-series]')) : [];
  var seriesBtns = Array.prototype.slice.call(root.querySelectorAll('.pc-series-btn'));
  var activeSeries = null;
  var activeIdx = -1;

  function clearTooltip() {
    activeIdx = -1;
    if (tooltip) {
      tooltip.setAttribute('data-open', 'false');
      tooltip.setAttribute('aria-hidden', 'true');
    }
    if (ring) ring.setAttribute('opacity', '0');
  }

  function renderTooltip(pt) {
    if (!tooltip || !stage || !chartSvg) return;
    while (tooltip.firstChild) tooltip.removeChild(tooltip.firstChild);

    var head = document.createElement('div');
    head.className = 'pc-tt-head';
    var swatch = document.createElement('span');
    swatch.className = 'pc-tt-swatch';
    swatch.style.backgroundColor = pt.color || '#00735c';
    var nameSpan = document.createElement('span');
    nameSpan.textContent = pt.name ? (pt.name + ' \u00b7 ' + pt.series) : pt.series;
    head.appendChild(swatch);
    head.appendChild(nameSpan);
    tooltip.appendChild(head);

    var meta = document.createElement('div');
    meta.className = 'pc-tt-meta';
    meta.textContent = pt.panel ? (pt.panel + ' \u00b7 ' + pt.xLabel) : pt.xLabel;
    tooltip.appendChild(meta);

    var val = document.createElement('div');
    val.className = 'pc-tt-val';
    val.textContent = pt.detail ? (pt.formattedValue + ' (' + pt.detail + ')') : pt.formattedValue;
    tooltip.appendChild(val);

    var vb = (chartSvg.getAttribute('viewBox') || '').trim().split(/\\s+/).map(Number);
    var vbW = vb[2] || payload.width || 900;
    var vbH = vb[3] || payload.height || 540;
    var stageRect = stage.getBoundingClientRect();
    var px = (pt.cx / vbW) * stageRect.width;
    var py = (pt.cy / vbH) * stageRect.height;

    tooltip.setAttribute('data-open', 'true');
    tooltip.setAttribute('aria-hidden', 'false');
    var ttW = tooltip.offsetWidth || 180;
    var ttH = tooltip.offsetHeight || 68;
    var left = Math.max(8, Math.min(stageRect.width - ttW - 8, px + 12));
    var top = Math.max(8, Math.min(stageRect.height - ttH - 8, py - ttH - 12));
    tooltip.style.left = Math.round(left) + 'px';
    tooltip.style.top = Math.round(top) + 'px';

    if (ring) {
      ring.setAttribute('cx', String(pt.cx));
      ring.setAttribute('cy', String(pt.cy));
      ring.setAttribute('stroke', pt.color || '#1c1a17');
      ring.setAttribute('opacity', '1');
    }
    if (live) {
      live.textContent = (pt.panel ? pt.panel + ', ' : '') + pt.series + ', ' + pt.xLabel + ': ' + pt.formattedValue + (pt.detail ? ', ' + pt.detail : '');
    }
  }

  function visibleHits() {
    if (!activeSeries) return hits;
    return hits.filter(function(el) { return el.getAttribute('data-pc-series') === activeSeries; });
  }

  function focusIndex(targetEl) {
    if (!targetEl) return;
    hits.forEach(function(el) { el.setAttribute('tabindex', el === targetEl ? '0' : '-1'); });
    targetEl.focus();
  }

  function activateByEl(el) {
    var idx = Number(el.getAttribute('data-pc-idx'));
    var pt = points[idx];
    if (!pt) return;
    activeIdx = idx;
    renderTooltip(pt);
  }

  hits.forEach(function(el) {
    el.addEventListener('mouseenter', function() { activateByEl(el); });
    el.addEventListener('focus', function() {
      hits.forEach(function(item) { item.setAttribute('tabindex', item === el ? '0' : '-1'); });
      activateByEl(el);
    });
    el.addEventListener('click', function() { activateByEl(el); });
    el.addEventListener('keydown', function(ev) {
      var list = visibleHits();
      if (!list.length) return;
      var pos = list.indexOf(el);
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        focusIndex(list[(pos + 1 + list.length) % list.length]);
      } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        focusIndex(list[(pos - 1 + list.length) % list.length]);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        focusIndex(list[0]);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        focusIndex(list[list.length - 1]);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        clearTooltip();
      }
    });
  });

  if (stage) {
    stage.addEventListener('mouseleave', function() {
      if (!document.activeElement || !stage.contains(document.activeElement)) {
        clearTooltip();
      }
    });
  }

  if (overlaySvg) {
    overlaySvg.addEventListener('focusout', function(ev) {
      var next = ev.relatedTarget;
      if (!next || !overlaySvg.contains(next)) {
        clearTooltip();
      }
    });
  }

  document.addEventListener('keydown', function(ev) {
    if (ev.key === 'Escape' && activeIdx >= 0) {
      clearTooltip();
    }
  });

  seriesBtns.forEach(function(btn) {
    btn.addEventListener('click', function() {
      var key = btn.getAttribute('data-pc-series');
      activeSeries = activeSeries === key ? null : key;
      seriesBtns.forEach(function(b) {
        b.setAttribute('aria-pressed', b.getAttribute('data-pc-series') === activeSeries ? 'true' : 'false');
      });
      marks.forEach(function(el) {
        var match = !activeSeries || el.getAttribute('data-pc-series') === activeSeries;
        el.style.opacity = match ? '' : '0.16';
      });
      hits.forEach(function(el) {
        var match = !activeSeries || el.getAttribute('data-pc-series') === activeSeries;
        el.style.pointerEvents = match ? 'auto' : 'none';
      });
      var list = visibleHits();
      if (list.length) {
        hits.forEach(function(el) { el.setAttribute('tabindex', el === list[0] ? '0' : '-1'); });
      }
      if (activeSeries && activeIdx >= 0 && points[activeIdx] && points[activeIdx].series !== activeSeries) {
        clearTooltip();
      }
    });
  });
})();`
}

let embedSequence = 0

function generateUniqueEmbedId(): string {
  const randomPart =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  return `purechart-${randomPart}-${++embedSequence}`
}

/**
 * Build a zero-CDN, responsive, WCAG 2.2 accessible interactive HTML+SVG export
 * for the given chart table and spec.
 */
export function buildInteractiveHtmlExport(
  table: DataTable,
  spec: ChartSpec,
  options: InteractiveHtmlExportOptions = {},
): InteractiveHtmlExportResult {
  const width = Math.round(options.width ?? DEFAULT_RENDER_SIZE.width)
  const height = Math.round(options.height ?? DEFAULT_RENDER_SIZE.height)
  const effectiveSpec: ChartSpec =
    options.palette === 'monochrome'
      ? {
          ...spec,
          chart: {
            ...spec.chart,
            style: { ...spec.chart.style, palette: 'mono' },
          },
        }
      : spec

  // HTML export renders the caption as responsive HTML below the chart, so
  // omit the duplicate SVG text caption to avoid doubling it.
  const svgSpec: ChartSpec = effectiveSpec.chart.caption.trim()
    ? {
        ...effectiveSpec,
        chart: { ...effectiveSpec.chart, caption: '' },
      }
    : effectiveSpec

  const rendered = renderChartSvg(table, svgSpec, {
    width,
    height,
    background: options.background,
  })

  const drawingDims: ChartDims = { width, height }
  const facets = facetLayout(table, svgSpec, drawingDims)
  const geometry = facets ? null : computeChartGeometry(table, svgSpec, drawingDims)

  const wcagBackground =
    typeof options.background === 'string' && options.background.trim()
      ? options.background.trim()
      : CHART_SURFACE
  const includeDataTable = options.includeDataTable !== false
  const wcag = auditChartWcag(table, effectiveSpec, {
    background: wcagBackground,
    dims: drawingDims,
    facets,
    geometry: geometry ?? undefined,
    altDescription: options.altDescription,
    includeTableNotice: includeDataTable,
  })

  if (rendered.message) {
    return {
      html: '',
      embedSnippet: '',
      wcag,
      pointCount: 0,
      seriesCount: 0,
      width,
      height,
      warnings: rendered.warnings,
      message: rendered.message,
    }
  }

  const points: InteractivePointPayload[] = []
  if (facets) {
    for (const panel of facets.panels) {
      if (panel.geometry.empty) continue
      collectGeometryPoints(
        panel.geometry,
        effectiveSpec,
        panel.frame.x,
        panel.frame.y + FACET_PANEL_TITLE_HEIGHT,
        panel.value,
        points,
      )
    }
  } else if (geometry) {
    collectGeometryPoints(geometry, effectiveSpec, 0, 0, undefined, points)
  }

  const uniqueSeries: Array<{ key: string; color: string }> = []
  const seenSeries = new Set<string>()
  for (const pt of points) {
    if (seenSeries.has(pt.series)) continue
    seenSeries.add(pt.series)
    uniqueSeries.push({ key: pt.series, color: pt.color })
  }

  const rawId = options.embedId ?? generateUniqueEmbedId()
  const embedId = rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'purechart-embed'

  const accessibleSvg = injectAccessibleSvgSemantics(rendered.svg, {
    title: wcag.altTitle,
    description: wcag.altDescription,
    idPrefix: embedId,
  })
  const responsiveSvg = makeResponsiveSvg(accessibleSvg, width, height, embedId)
  const hitOverlaySvg = buildHitOverlaySvg(points, width, height)

  const seriesButtonsHtml =
    uniqueSeries.length > 1
      ? `<div class="pc-series-bar" role="group" aria-label="Filter series">${uniqueSeries
          .map(
            s =>
              `<button type="button" class="pc-series-btn" data-pc-series="${escapeHtml(s.key)}" aria-pressed="false"><span class="pc-tt-swatch" style="background:${sanitizeSvgColor(s.color, '#00735c')}"></span>${escapeHtml(s.key)}</button>`,
          )
          .join('')}</div>`
      : ''

  const hintHtml =
    points.length > 0
      ? `<p class="pc-hint">Hover or focus data points · Arrow keys to navigate (${points.length} points)</p>`
      : ''

  const toolbarHtml =
    seriesButtonsHtml || hintHtml
      ? `<div class="pc-toolbar">${seriesButtonsHtml}${hintHtml}</div>`
      : ''

  const captionHtml = effectiveSpec.chart.caption.trim()
    ? `<p class="pc-caption">${escapeHtml(effectiveSpec.chart.caption.trim())}</p>`
    : ''

  const dataTableHtml = includeDataTable
    ? `<details class="pc-table-details"><summary>View accessible data table (${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'})</summary>${buildAccessibleDataTableHtml(table, effectiveSpec)}</details>`
    : ''

  const dataJson = safeJsonForScript({
    title: wcag.altTitle,
    width,
    height,
    points,
  })

  const styles = buildScopedStyles(`#${embedId}`)
  const script = buildInteractiveScript(embedId)

  const embedSnippet = `<section id="${embedId}" class="purechart-embed" aria-label="${escapeHtml(wcag.altTitle)}">
<style>${styles}</style>
<div class="pc-stage">
${responsiveSvg}
${hitOverlaySvg}
<div class="pc-tooltip" role="tooltip" data-open="false" aria-hidden="true"></div>
<div class="pc-live pc-sr-only" aria-live="polite" aria-atomic="true"></div>
</div>
${toolbarHtml}${captionHtml}${dataTableHtml}
<script type="application/json">${dataJson}</script>
<script>${script}</script>
</section>\n`

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(wcag.altTitle)}</title>
<style>
:root{color-scheme:light;-webkit-text-size-adjust:100%;text-size-adjust:100%;}
html,body{margin:0;padding:0;background:#eef0f2;color:#14171a;font-family:${EMBED_FONT_STACK};-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;}
body{min-width:0;overflow-x:hidden;}
main{box-sizing:border-box;max-width:1040px;margin:24px auto;padding:0 16px;}
@media (max-width:640px){main{margin:12px auto;padding:0 8px;}}
@media (max-width:390px){main{margin:0;padding:0;}}
@media print{@page{margin:14mm;}html,body{background:#ffffff;color:#000000;}main{max-width:none;margin:0;padding:0;}}
</style>
</head>
<body>
<main>
${embedSnippet}</main>
</body>
</html>
`

  return {
    html,
    embedSnippet,
    wcag,
    pointCount: points.length,
    seriesCount: uniqueSeries.length,
    width,
    height,
    warnings: rendered.warnings,
    message: null,
  }
}
