import { describe, expect, it } from 'vitest'
import { buildInteractiveHtmlExport } from './chartExport'
import { defaultSpec, type ChartSpec } from './chartSpec'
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

function lineSpec(): ChartSpec {
  const spec = defaultSpec('Regional rainfall')
  spec.chart.type = 'line'
  spec.chart.encodings = { x: 'month', y: ['rainfall_mm'], series: 'region' }
  spec.chart.style.palette = 'purescience-accessible'
  spec.chart.caption = 'South recorded the highest monthly rainfall.'
  return spec
}

describe('Zero-CDN responsive interactive HTML/SVG export', () => {
  const table = parseTable(RAINFALL_CSV)

  it('produces a 100% self-contained HTML bundle with zero external scripts, links, or CDN URLs', () => {
    const result = buildInteractiveHtmlExport(table, lineSpec(), {
      width: 900,
      height: 540,
      embedId: 'pc-test-1',
    })

    expect(result.message).toBeNull()
    expect(result.pointCount).toBe(9)
    expect(result.seriesCount).toBe(3)
    expect(result.wcag.passes).toBe(true)

    for (const output of [result.html, result.embedSnippet]) {
      // Zero external script or stylesheet tags, zero CDN or Google Fonts URLs
      expect(output).not.toMatch(/<script[^>]+src\s*=/i)
      expect(output).not.toMatch(/<link[^>]+href\s*=/i)
      expect(output).not.toMatch(/@import/i)
      expect(output).not.toMatch(/https?:\/\/(?:cdn|fonts|unpkg|jsdelivr|cdnjs|googleapis)/i)
      expect(output).not.toMatch(/url\(\s*['"]?https?:/i)
      // Responsive viewBox SVG sizing (no fixed width/height attribute locking the root svg)
      expect(output).toMatch(/<svg[^>]*viewBox="0 0 900 540"/)
      expect(output).toMatch(/<svg[^>]*class="pc-svg"/)
      expect(output).not.toMatch(/<svg[^>]*\swidth="900"/)
      // Semantic WCAG SVG tags & ARIA data table fallback
      expect(output).toContain('role="img"')
      expect(output).toContain('aria-labelledby="pc-test-1-title pc-test-1-desc"')
      expect(output).toContain('<title id="pc-test-1-title">Regional rainfall</title>')
      expect(output).toContain('<desc id="pc-test-1-desc">')
      expect(output).toContain('<table class="pc-data-table"')
      expect(output).toContain('<details class="pc-table-details">')
      // Keyboard navigation & inline safe DOM tooltips (no innerHTML)
      expect(output).toContain('ArrowRight')
      expect(output).toContain('ArrowLeft')
      expect(output).toContain('Escape')
      expect(output).toContain('aria-live="polite"')
      expect(output).not.toContain('innerHTML')
      // Print CSS rules
      expect(output).toContain('@media print')
    }
  })

  it('properly escapes XSS payloads in title, caption, series names, categories, and JSON script block', () => {
    const xssCsv = [
      'month,region,value',
      '"2026-01</script><script>alert(1)</script>","<img src=x onerror=alert(2)>",42',
      '"2026-02","<svg onload=alert(3)>",58',
    ].join('\n')
    const xssTable = parseTable(xssCsv)
    const spec = defaultSpec('</title><script>alert("title")</script>')
    spec.chart.type = 'bar'
    spec.chart.encodings = { x: 'month', y: ['value'], series: 'region' }
    spec.chart.caption = 'Caption <img src=x onerror=alert("cap")>'

    const result = buildInteractiveHtmlExport(xssTable, spec, {
      embedId: 'pc-xss',
    })

    expect(result.message).toBeNull()
    expect(result.html).not.toContain('<script>alert(')
    expect(result.html).not.toContain('</script><script>')
    expect(result.html).not.toContain('<img src=x')
    expect(result.html).not.toContain('<svg onload=')
    expect(result.html).toContain('\\u003c/script\\u003e')
    expect(result.html).toContain('&lt;/title&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;')
  })

  it('supports bar charts, radial pie/donut charts, and faceted charts cleanly', () => {
    const pieCsv = ['country,share', 'Iceland,99', 'Norway,98', 'Brazil,85'].join('\n')
    const pieTable = parseTable(pieCsv)
    const pieSpec = defaultSpec('Renewable share')
    pieSpec.chart.type = 'donut'
    pieSpec.chart.encodings = { x: 'country', y: ['share'], series: null }
    pieSpec.chart.style.palette = 'okabe-ito'

    const pieResult = buildInteractiveHtmlExport(pieTable, pieSpec, {
      embedId: 'pc-pie',
    })
    expect(pieResult.message).toBeNull()
    expect(pieResult.pointCount).toBe(3)
    expect(pieResult.wcag.passes).toBe(true)
    expect(pieResult.html).toContain('of total')

    const facetSpec = lineSpec()
    facetSpec.chart.facet = { column: 'region', columns: 0 }
    const facetResult = buildInteractiveHtmlExport(table, facetSpec, {
      embedId: 'pc-facet',
    })
    expect(facetResult.message).toBeNull()
    expect(facetResult.pointCount).toBe(9)
  })

  it('respects includeDataTable: false while keeping semantic SVG <title> and <desc>', () => {
    const result = buildInteractiveHtmlExport(table, lineSpec(), {
      includeDataTable: false,
      embedId: 'pc-no-table',
    })
    expect(result.message).toBeNull()
    expect(result.html).toContain('<title id="pc-no-table-title">')
    expect(result.html).toContain('<desc id="pc-no-table-desc">')
    expect(result.html).not.toContain('Table follows.')
    expect(result.html).not.toContain('<table class="pc-data-table"')
  })

  it('excludes clipped points outside explicit axis bounds and sizes bubble hit targets to rendered radius', () => {
    const clippedSpec = lineSpec()
    clippedSpec.chart.axes.y = { ...clippedSpec.chart.axes.y, min: 100, max: 130 }
    const clipped = buildInteractiveHtmlExport(table, clippedSpec, { embedId: 'pc-clip' })
    expect(clipped.message).toBeNull()
    // Only points with rainfall_mm in [100, 130] remain visible (4 of 9)
    expect(clipped.pointCount).toBe(4)

    const bubbleCsv = [
      'city,x,y,pop',
      'Small,10,20,1',
      'Large,50,60,100',
    ].join('\n')
    const bubbleTable = parseTable(bubbleCsv)
    const bubbleSpec = defaultSpec('Cities')
    bubbleSpec.chart.type = 'bubble'
    bubbleSpec.chart.encodings = { x: 'x', y: ['y'], series: null, size: 'pop' }
    const bubble = buildInteractiveHtmlExport(bubbleTable, bubbleSpec, { embedId: 'pc-bub' })
    expect(bubble.message).toBeNull()
    expect(bubble.pointCount).toBe(2)
    // Large bubble hit circle should have radius > 12 (matching rendered bubble)
    const radii = [...bubble.embedSnippet.matchAll(/<circle class="pc-hit"[^>]*\sr="([0-9.]+)"/g)].map(m => Number(m[1]))
    expect(radii).toHaveLength(2)
    expect(Math.max(...radii)).toBeGreaterThan(15)
    // Global Escape and overlay focusout dismissal handlers are present
    expect(bubble.embedSnippet).toContain("addEventListener('focusout'")
    expect(bubble.embedSnippet).toContain("document.addEventListener('keydown'")
  })

  it('keeps role="img" SVG separate from sibling focusable hit overlay and scopes internal IDs & font CSS', () => {
    const first = buildInteractiveHtmlExport(table, lineSpec())
    const second = buildInteractiveHtmlExport(table, lineSpec())
    expect(first.message).toBeNull()
    expect(second.message).toBeNull()

    // Unique per-export section IDs so two copied snippets never collide
    const id1 = /<section id="([^"]+)"/.exec(first.embedSnippet)?.[1]
    const id2 = /<section id="([^"]+)"/.exec(second.embedSnippet)?.[1]
    expect(id1).toBeTruthy()
    expect(id2).toBeTruthy()
    expect(id1).not.toBe(id2)

    // No unqualified `text { font-family: ... }` `<style>` block inside the inline SVG
    expect(first.embedSnippet).not.toMatch(/<style>\s*text\s*\{\s*font-family:/i)
    expect(first.embedSnippet).toContain(`#${id1} .pc-svg text{font-family:`)

    // Separate accessibility subtrees: pc-svg (role="img") has no pc-hit descendants;
    // sibling pc-hit-overlay holds all focusable controls
    const svgMatch = /<svg[^>]*class="pc-svg"[\s\S]*?<\/svg>/.exec(first.embedSnippet)
    const overlayMatch = /<svg[^>]*class="pc-hit-overlay"[\s\S]*?<\/svg>/.exec(first.embedSnippet)
    expect(svgMatch?.[0]).toContain('role="img"')
    expect(svgMatch?.[0]).not.toContain('class="pc-hit"')
    expect(svgMatch?.[0]).toContain('data-pc-series="North"')
    expect(overlayMatch?.[0]).toContain('role="group"')
    expect(overlayMatch?.[0]).toContain('class="pc-hit"')
  })

  it('uses full slice paths for pie/donut hit targets, preserves literal $& labels and small nonzero values', () => {
    const csv = ['item,amount', '"A $& B",0.0001', '"C",0.0003'].join('\n')
    const smallTable = parseTable(csv)
    const pieSpec = defaultSpec('Small shares')
    pieSpec.chart.type = 'donut'
    pieSpec.chart.encodings = { x: 'item', y: ['amount'], series: null }
    pieSpec.chart.style.palette = 'purescience-accessible'

    const res = buildInteractiveHtmlExport(smallTable, pieSpec, { embedId: 'pc-small' })
    expect(res.message).toBeNull()
    // Full slice path hit targets
    expect(res.embedSnippet).toMatch(/<path class="pc-hit"[^>]*d="M/)
    // Literal $& preserved without injecting </svg>
    expect(res.embedSnippet).toContain('A $&amp; B')
    // Small nonzero value 0.0001 preserved in both tooltip payload and fallback table
    expect(res.embedSnippet).toContain('"formattedValue":"0.0001"')
    expect(res.embedSnippet).toContain('<td class="pc-num">0.0001</td>')
  })
})
