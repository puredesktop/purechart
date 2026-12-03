import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ExportPanel } from './ExportPanel'
import type { ChartSession } from '../hooks/useChartSession'
import { defaultSpec, type ChartSpec } from '../lib/chartSpec'
import { parseTable } from '../lib/dataParse'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CSV = [
  'month,region,rainfall_mm',
  '2026-01,North,92',
  '2026-02,North,108',
  '2026-01,Central,68',
  '2026-02,Central,74',
  '2026-01,South,115',
  '2026-02,South,122',
].join('\n')

function makeSession(palette: string): {
  session: ChartSession
  setPalette: ReturnType<typeof vi.fn>
} {
  const table = parseTable(CSV)
  const spec: ChartSpec = defaultSpec('Regional rainfall')
  spec.chart.type = 'line'
  spec.chart.encodings = { x: 'month', y: ['rainfall_mm'], series: 'region' }
  spec.chart.style.palette = palette
  spec.chart.style.directLabels = true

  const setPalette = vi.fn()
  const session = {
    spec,
    table,
    figures: [],
    staleFigures: [],
    orphanedFigures: [],
    setPalette,
    exportSvg: vi.fn(async () => null),
    exportPng: vi.fn(async () => null),
    rerenderFigures: vi.fn(async () => 0),
    forgetFigure: vi.fn(async () => undefined),
  } as unknown as ChartSession

  return { session, setPalette }
}

describe('ExportPanel WCAG 2.2 & Zero-CDN interactive export UI', () => {
  it('flags WCAG contrast issues on the science palette and auto-fixes in 1 click', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const { session, setPalette } = makeSession('science')

    try {
      await act(async () => root.render(<ExportPanel session={session} />))
      expect(container.textContent).toContain('WCAG 2.2 Accessibility')
      expect(container.textContent).toContain('Auto-fix with PureScience Accessible palette')

      const autoFixBtn = [...container.querySelectorAll('button')].find(btn =>
        btn.textContent?.includes('Auto-fix with PureScience Accessible palette'),
      )!
      expect(autoFixBtn).toBeDefined()
      await act(async () => autoFixBtn.click())
      expect(setPalette).toHaveBeenCalledWith('purescience-accessible')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('shows AA Pass on PureScience Accessible and toggles interactive HTML preview', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const { session, setPalette } = makeSession('purescience-accessible')

    try {
      await act(async () => root.render(<ExportPanel session={session} />))
      expect(container.textContent).toContain('AA Pass')
      expect(container.textContent).not.toContain('Auto-fix with PureScience Accessible palette')

      const okabeBtn = [...container.querySelectorAll('button')].find(btn =>
        btn.textContent?.includes('Okabe-Ito'),
      )!
      await act(async () => okabeBtn.click())
      expect(setPalette).toHaveBeenCalledWith('okabe-ito')

      const previewBtn = [...container.querySelectorAll('button')].find(btn =>
        btn.textContent?.includes('Preview interactive bundle'),
      )!
      await act(async () => previewBtn.click())
      const iframe = container.querySelector('iframe')
      expect(iframe).not.toBeNull()
      expect(iframe?.getAttribute('srcdoc')).toContain('<!DOCTYPE html>')
      expect(iframe?.getAttribute('srcdoc')).not.toMatch(/<script[^>]+src=/i)
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('reports remaining overflow issues honestly when switching palette on a 9-series chart', async () => {
    const rows = ['month,series,val']
    for (let i = 1; i <= 9; i += 1) {
      rows.push(`2026-01,S${i},${i * 10}`)
      rows.push(`2026-02,S${i},${i * 12}`)
    }
    const nineTable = parseTable(rows.join('\n'))
    const nineSpec = defaultSpec('Nine series')
    nineSpec.chart.type = 'line'
    nineSpec.chart.encodings = { x: 'month', y: ['val'], series: 'series' }
    nineSpec.chart.style.palette = 'science'
    nineSpec.chart.style.directLabels = true

    const setPalette = vi.fn()
    const session = {
      spec: nineSpec,
      table: nineTable,
      figures: [],
      staleFigures: [],
      orphanedFigures: [],
      setPalette,
      exportSvg: vi.fn(async () => null),
      exportPng: vi.fn(async () => null),
      rerenderFigures: vi.fn(async () => 0),
      forgetFigure: vi.fn(async () => undefined),
    } as unknown as ChartSession

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<ExportPanel session={session} />))
      const autoFixBtn = [...container.querySelectorAll('button')].find(btn =>
        btn.textContent?.includes('Auto-fix with PureScience Accessible palette'),
      )!
      await act(async () => autoFixBtn.click())
      expect(setPalette).toHaveBeenCalledWith('purescience-accessible')
      expect(container.textContent).not.toContain('WCAG 2.2 AA verified')
      expect(container.textContent).toContain('facet by a category or fold extra series into Other')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})
