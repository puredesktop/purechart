import { describe, expect, it } from 'vitest'
import {
  CONTRAST_MIN,
  CONTRAST_TEXT_MIN,
  contrastRatio,
  relativeLuminance,
  simulateColorHex,
} from './chartColorMath'
import {
  applyWcagPaletteAutoFix,
  auditChartWcag,
  buildAccessibleDataTableHtml,
  checkWcagContrast,
  injectAccessibleSvgSemantics,
} from './chartWcag'
import { reviewChart } from './chartReview'
import { defaultSpec, type ChartSpec } from './chartSpec'
import {
  ACCESSIBLE_PALETTE_IDS,
  CHART_PALETTES,
  DEFAULT_ACCESSIBLE_PALETTE_ID,
} from './chartTheme'
import { parseTable } from './dataParse'

const RAINFALL_CSV = [
  'month,region,rainfall_mm',
  '2026-01,North,92',
  '2026-02,North,84',
  '2026-03,North,108',
  '2026-01,Central,68',
  '2026-02,Central,61',
  '2026-03,Central,74',
  '2026-01,South,115',
  '2026-02,South,109',
  '2026-03,South,122',
].join('\n')

function makeLineSpec(palette: string, directLabels = true): ChartSpec {
  const spec = defaultSpec('Regional rainfall')
  spec.chart.type = 'line'
  spec.chart.encodings = { x: 'month', y: ['rainfall_mm'], series: 'region' }
  spec.chart.style = {
    ...spec.chart.style,
    palette,
    directLabels,
  }
  return spec
}

describe('WCAG 2.2 relative luminance & contrast ratio math', () => {
  it('computes exact WCAG 2.2 relative luminance anchors (black=0, white=1, primary channels)', () => {
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 6)
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 6)
    expect(relativeLuminance('#ff0000')).toBeCloseTo(0.2126, 4)
    expect(relativeLuminance('#00ff00')).toBeCloseTo(0.7152, 4)
    expect(relativeLuminance('#0000ff')).toBeCloseTo(0.0722, 4)
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 4)
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(CONTRAST_TEXT_MIN)
    expect(contrastRatio('#949494', '#ffffff')).toBeGreaterThanOrEqual(CONTRAST_MIN)
    expect(contrastRatio('#949494', '#ffffff')).toBeLessThan(CONTRAST_TEXT_MIN)
  })

  it('distinguishes graphical (>= 3.0:1, SC 1.4.11) from text (>= 4.5:1, SC 1.4.3) checks', () => {
    // #2a78d6 on #fcfcfb is ~4.30:1 — passes graphical 3:1, fails text 4.5:1
    const graphic = checkWcagContrast({
      id: 'g',
      target: 'North',
      role: 'graphic',
      foreground: '#2a78d6',
      background: '#fcfcfb',
    })
    const text = checkWcagContrast({
      id: 't',
      target: 'North label',
      role: 'text',
      foreground: '#2a78d6',
      background: '#fcfcfb',
    })
    expect(graphic.criterion).toBe('1.4.11')
    expect(graphic.required).toBe(3)
    expect(graphic.passes).toBe(true)

    expect(text.criterion).toBe('1.4.3')
    expect(text.required).toBe(4.5)
    expect(text.passes).toBe(false)
    expect(text.message).toContain('1.4.3')
  })

  it('simulates CVD colors deterministically as valid hex strings', () => {
    for (const vision of ['protan', 'deutan', 'tritan'] as const) {
      expect(simulateColorHex('#00735c', vision)).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})

describe('WCAG 2.2 chart audit & 1-click palette auto-fix', () => {
  const table = parseTable(RAINFALL_CSV)

  it('flags pale graphic marks and low-contrast direct labels on the default science palette', () => {
    const spec = makeLineSpec('science', true)
    const report = auditChartWcag(table, spec)
    expect(report.passes).toBe(false)
    expect(report.graphicPassed).toBe(false) // South uses #1baf7a (~2.74:1 < 3.0)
    expect(report.textPassed).toBe(false) // Direct labels use science hues (< 4.5)
    expect(report.issues.some(i => i.role === 'graphic' && i.criterion === '1.4.11')).toBe(true)
    expect(report.issues.some(i => i.role === 'text' && i.criterion === '1.4.3')).toBe(true)
    expect(report.recommendedPaletteId).toBe(DEFAULT_ACCESSIBLE_PALETTE_ID)
  })

  it('1-click auto-fix switches to PureScience Accessible and passes every WCAG 2.2 check', () => {
    const original = makeLineSpec('science', true)
    const fixed = applyWcagPaletteAutoFix(original)
    expect(fixed.chart.style.palette).toBe('purescience-accessible')
    // Preserves title, encodings, and style toggles
    expect(fixed.title).toBe(original.title)
    expect(fixed.chart.encodings).toEqual(original.chart.encodings)
    expect(fixed.chart.style.directLabels).toBe(true)

    const report = auditChartWcag(table, fixed)
    expect(report.passes).toBe(true)
    expect(report.graphicPassed).toBe(true)
    expect(report.textPassed).toBe(true)
    expect(report.issues).toHaveLength(0)

    // Also passes PureChart Second Look perceptual/CVD review with zero blocking findings
    const review = reviewChart(table, fixed)
    expect(review.findings.filter(f => f.severity === 'blocking')).toHaveLength(0)
  })

  it('verifies every built-in color-blind-safe palette clears >= 4.5:1 text & >= 3:1 graphical contrast', () => {
    for (const id of ACCESSIBLE_PALETTE_IDS) {
      const palette = CHART_PALETTES[id]
      for (const hex of palette.colors) {
        expect(contrastRatio(hex, '#fcfcfb')).toBeGreaterThanOrEqual(CONTRAST_TEXT_MIN)
      }
      const spec = makeLineSpec(id, true)
      const report = auditChartWcag(table, spec)
      expect(report.passes).toBe(true)
      expect(report.issues).toHaveLength(0)
    }
  })

  it('flags dark-on-dark typography when audited against a dark chart background', () => {
    const spec = makeLineSpec('purescience-accessible', true)
    const report = auditChartWcag(table, spec, { background: '#141414' })
    expect(report.passes).toBe(false)
    expect(report.issues.some(i => i.id === 'text-title' && i.role === 'text')).toBe(true)
  })

  it('audits rendered bar marks at 68% fill opacity so pale bars fail SC 1.4.11 and auto-fix clears them', () => {
    const barCsv = ['country,pct', 'Iceland,99', 'Norway,98'].join('\n')
    const barTable = parseTable(barCsv)
    const barSpec = defaultSpec('Renewable share')
    barSpec.chart.type = 'bar'
    barSpec.chart.encodings = { x: 'country', y: ['pct'], series: null }
    barSpec.chart.style.palette = 'science'

    // #2a78d6 at 68% fillOpacity over #fcfcfb composites to ~2.58:1 (< 3.0:1)
    const before = auditChartWcag(barTable, barSpec)
    expect(before.passes).toBe(false)
    expect(before.graphicPassed).toBe(false)
    expect(before.issues.some(i => i.role === 'graphic' && i.ratio < 3)).toBe(true)

    const fixed = applyWcagPaletteAutoFix(barSpec)
    const after = auditChartWcag(barTable, fixed)
    expect(after.passes).toBe(true)
    expect(after.graphicPassed).toBe(true)
  })

  it('verifies every accessible palette at FULL advertised capacity against WCAG 2.2 AND Second Look CVD floors', () => {
    for (const id of ACCESSIBLE_PALETTE_IDS) {
      const palette = CHART_PALETTES[id]
      const rows = ['month,series,value']
      for (let i = 0; i < palette.colors.length; i += 1) {
        rows.push(`2026-01,S${i + 1},${10 + i * 5}`)
        rows.push(`2026-02,S${i + 1},${14 + i * 5}`)
      }
      const fullTable = parseTable(rows.join('\n'))
      const lineSpec = makeLineSpec(id, true)
      lineSpec.chart.encodings = { x: 'month', y: ['value'], series: 'series' }

      const wcag = auditChartWcag(fullTable, lineSpec)
      expect(wcag.passes).toBe(true)

      const review = reviewChart(fullTable, lineSpec)
      expect(review.findings.filter(f => f.severity === 'blocking')).toHaveLength(0)
      expect(review.colour.worstNormal).toBeGreaterThanOrEqual(15)
      expect(review.colour.worstCvd).toBeGreaterThanOrEqual(8)

      // Also clears bar 68% opacity across every slot
      const barSpec = makeLineSpec(id, false)
      barSpec.chart.type = 'grouped-bar'
      barSpec.chart.encodings = { x: 'month', y: ['value'], series: 'series' }
      expect(auditChartWcag(fullTable, barSpec).passes).toBe(true)
    }
  })

  it('audits and describes rendered facet panels when a pie is faceted by its series column', () => {
    const csv = [
      'group,category,amount',
      'Q1,Alpha,40',
      'Q1,Beta,60',
      'Q2,Alpha,55',
      'Q2,Beta,45',
    ].join('\n')
    const facetTable = parseTable(csv)
    const spec = defaultSpec('Quarterly mix')
    spec.chart.type = 'pie'
    spec.chart.encodings = { x: 'category', y: ['amount'], series: 'group' }
    spec.chart.facet = { column: 'group', columns: 0 }
    spec.chart.style.palette = 'purescience-accessible'

    const report = auditChartWcag(facetTable, spec)
    expect(report.passes).toBe(true)
    expect(report.checks.some(c => c.role === 'graphic' && c.target === 'Alpha')).toBe(true)
    expect(report.altDescription).toContain('2 panels')
    expect(report.altDescription).not.toContain('Clear Series')
  })

  it('audits stacked-bar value labels against composited segment fills and passes on PureScience Accessible', () => {
    const stackedSpec = makeLineSpec('purescience-accessible', false)
    stackedSpec.chart.type = 'stacked-bar'
    const report = auditChartWcag(table, stackedSpec)
    expect(report.checks.some(c => c.id.startsWith('text-stacked-'))).toBe(true)
    expect(report.passes).toBe(true)
  })
})

describe('semantic SVG metadata & ARIA HTML data table fallback', () => {
  it('injects role="img", aria-labelledby, and escaped <title>/<desc> into SVG markup', () => {
    const rawSvg = '<svg viewBox="0 0 600 400" aria-label="Old"><rect width="10" height="10" /></svg>'
    const enriched = injectAccessibleSvgSemantics(rawSvg, {
      title: 'Q3 Revenue <script>alert(1)</script>',
      description: 'Line chart showing "North" & <South> trends.',
      idPrefix: 'chart-1',
    })
    expect(enriched).toContain('role="img"')
    expect(enriched).toContain('aria-labelledby="chart-1-title chart-1-desc"')
    expect(enriched).not.toContain('aria-label="Old"')
    expect(enriched).toContain(
      '<title id="chart-1-title">Q3 Revenue &lt;script&gt;alert(1)&lt;/script&gt;</title>',
    )
    expect(enriched).toContain(
      '<desc id="chart-1-desc">Line chart showing &quot;North&quot; &amp; &lt;South&gt; trends.</desc>',
    )
  })

  it('generates semantic ARIA HTML <table> fallback and escapes XSS payloads in headers and cells', () => {
    const xssCsv = [
      'region,"<script>alert(1)</script>"',
      '"<img src=x onerror=alert(1)>",42',
      '"South & East",88.5',
    ].join('\n')
    const table = parseTable(xssCsv)
    const spec = defaultSpec('Safety <script>x</script>')
    const html = buildAccessibleDataTableHtml(table, spec)

    expect(html).toContain('<table class="pc-data-table"')
    expect(html).toContain('<caption>Safety &lt;script&gt;x&lt;/script&gt; — underlying data table</caption>')
    expect(html).toContain('<th scope="col">&lt;script&gt;alert(1)&lt;/script&gt;</th>')
    expect(html).toContain('<th scope="row">&lt;img src=x onerror=alert(1)&gt;</th>')
    expect(html).toContain('South &amp; East')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img ')
  })
})
