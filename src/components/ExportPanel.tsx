import { ChartPanel } from './ChartPanel'
import { useEffect, useId, useMemo, useState } from 'react'
import { styled } from 'styled-components'
import type { ChartSession } from '../hooks/useChartSession'
import { renderChartSvg } from '../lib/chartRender'
import {
  auditChartWcag,
  buildInteractiveHtmlExport,
  serializeTableCsv,
  serializeTableJson,
  summarizeInteractiveGeometry,
  svgToPngBytes,
} from '../lib/chartExport'
import { reviewChart } from '../lib/chartReview'
import { CVD_SVG_MATRICES, type ColorVision } from '../lib/chartColorMath'
import {
  ACCESSIBLE_PALETTE_IDS,
  CHART_PALETTES,
  DEFAULT_ACCESSIBLE_PALETTE_ID,
} from '../lib/chartTheme'
import { SelectField } from './SelectField'
import { sayStale, type FigurePalette } from '../lib/chartFigures'
import { enterprise } from '../enterpriseLook'
import { primaryLook, selectedRow } from '../ui/look'

const PRESETS = [
  { id: 'report', label: 'Report figure', width: 1200, height: 800, scale: 1 },
  { id: 'slides', label: 'Slides · 16:9', width: 1600, height: 900, scale: 1 },
  { id: 'print', label: 'Print · high resolution', width: 1800, height: 1200, scale: 2 },
]

type VisionMode = 'normal' | ColorVision
type FeedbackScope = 'wcag' | 'web' | 'static'

const VISION_OPTIONS: Array<{ id: VisionMode; label: string }> = [
  { id: 'normal', label: 'Normal vision' },
  { id: 'protan', label: 'Protanopia (red-weak)' },
  { id: 'deutan', label: 'Deuteranopia (green-weak)' },
  { id: 'tritan', label: 'Tritanopia (blue-weak)' },
]

const CRITERION_NAMES: Record<string, string> = {
  '1.4.3': 'Contrast (Minimum)',
  '1.4.11': 'Non-text Contrast',
}

const MAX_LISTED_ISSUES = 4

function safeStem(title: string): string {
  const stem = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return stem || 'untitled-chart'
}

function triggerDownload(fileName: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function ExportPanel({ session }: { session: ChartSession }) {
  const filterUid = useId().replace(/:/g, '')
  const [presetId, setPresetId] = useState(PRESETS[0]!.id)
  const [drafts, setDrafts] = useState({
    width: String(PRESETS[0]!.width),
    height: String(PRESETS[0]!.height),
    scale: String(PRESETS[0]!.scale),
  })
  const [transparent, setTransparent] = useState(false)
  const [palette, setPalette] = useState<FigurePalette>('source')
  const [visionMode, setVisionMode] = useState<VisionMode>('normal')
  const [customAltText, setCustomAltText] = useState<string | null>(null)
  const [includeDataTable, setIncludeDataTable] = useState(true)
  const [showInteractivePreview, setShowInteractivePreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{
    tone: 'status' | 'alert'
    scope: FeedbackScope
    message: string
  } | null>(null)

  const width = drafts.width.trim() === '' ? NaN : Math.round(Number(drafts.width))
  const height = drafts.height.trim() === '' ? NaN : Math.round(Number(drafts.height))
  const scale = drafts.scale.trim() === '' ? NaN : Math.round(Number(drafts.scale))
  const valid =
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Number.isFinite(scale) &&
    scale >= 1 &&
    scale <= 4 &&
    width >= 320 &&
    width <= 4096 &&
    height >= 240 &&
    height <= 4096 &&
    width * height * scale ** 2 <= 40_000_000

  // The preview is drawn the way the file will be: one ink means one ink.
  const previewSpec = useMemo(
    () =>
      palette === 'monochrome'
        ? { ...session.spec, chart: { ...session.spec.chart, style: { ...session.spec.chart.style, palette: 'mono' } } }
        : session.spec,
    [session.spec, palette],
  )
  const preview = useMemo(
    () =>
      valid
        ? renderChartSvg(session.table, previewSpec, {
            width,
            height,
            background: transparent ? null : undefined,
          })
        : null,
    [session.table, previewSpec, width, height, transparent, valid],
  )
  const focusedChartId = session.sheet?.focusedId ?? null
  useEffect(() => {
    setCustomAltText(null)
  }, [focusedChartId])

  const wcag = useMemo(
    () =>
      valid
        ? auditChartWcag(session.table, previewSpec, {
            background: transparent ? null : undefined,
            dims: { width, height },
            includeTableNotice: includeDataTable,
          })
        : null,
    [session.table, previewSpec, transparent, width, height, includeDataTable, valid],
  )
  const cvdWarning = useMemo(() => {
    if (!valid) return null
    const rev = reviewChart(session.table, previewSpec)
    const finding = rev.findings.find(
      f => f.id === 'colour-cvd' || f.id === 'colour-indistinct',
    )
    return finding ? finding.title : null
  }, [session.table, previewSpec, valid])
  const webSummary = useMemo(
    () =>
      valid
        ? summarizeInteractiveGeometry(session.table, previewSpec, {
            width,
            height,
          })
        : null,
    [session.table, previewSpec, width, height, valid],
  )
  const buildWebBundle = () =>
    buildInteractiveHtmlExport(session.table, session.spec, {
      width,
      height,
      background: transparent ? null : undefined,
      palette,
      altDescription: customAltText ?? undefined,
      includeDataTable,
    })
  const interactivePreviewBundle = useMemo(
    () =>
      showInteractivePreview && valid
        ? buildInteractiveHtmlExport(session.table, session.spec, {
            width,
            height,
            background: transparent ? null : undefined,
            palette,
            altDescription: customAltText ?? undefined,
            includeDataTable,
          })
        : null,
    [
      showInteractivePreview,
      session.table,
      session.spec,
      width,
      height,
      transparent,
      palette,
      customAltText,
      includeDataTable,
      valid,
    ],
  )

  const applyAccessiblePalette = (paletteId: string, label: string) => {
    setPalette('source')
    session.setPalette(paletteId)
    const nextSpec = {
      ...session.spec,
      chart: {
        ...session.spec.chart,
        style: { ...session.spec.chart.style, palette: paletteId },
      },
    }
    const verified = auditChartWcag(session.table, nextSpec, {
      background: transparent ? null : undefined,
      dims: valid ? { width, height } : undefined,
      includeTableNotice: includeDataTable,
    })
    const nextReview = reviewChart(session.table, nextSpec)
    const pairwiseCvd = nextReview.findings.find(
      f => f.id === 'colour-cvd' || f.id === 'colour-indistinct',
    )
    if (verified.passes && !pairwiseCvd) {
      setFeedback({
        tone: 'status',
        scope: 'wcag',
        message: `Switched palette to ${label} (WCAG 2.2 AA verified).`,
      })
    } else if (verified.passes && pairwiseCvd) {
      setFeedback({
        tone: 'alert',
        scope: 'wcag',
        message: `Switched to ${label} (contrast passes, but pairwise colour check flagged: ${pairwiseCvd.title} — see Review to facet or fold series).`,
      })
    } else {
      setFeedback({
        tone: 'alert',
        scope: 'wcag',
        message: `Switched palette to ${label}, but ${verified.issues.length} contrast ${verified.issues.length === 1 ? 'issue remains' : 'issues remain'} — facet by a category or fold extra series into Other.`,
      })
    }
  }

  const exporting = async (format: 'svg' | 'png') => {
    setBusy(true)
    setFeedback(null)
    try {
      await (format === 'svg' ? session.exportSvg : session.exportPng)(null, {
        width,
        height,
        scale,
        transparent,
        palette,
        ...(format === 'svg'
          ? { altDescription: customAltText ?? wcag?.altDescription }
          : {}),
      })
    } finally {
      setBusy(false)
    }
  }
  const downloadInteractiveHtml = () => {
    if (!valid || webSummary?.message) return
    const bundle = buildWebBundle()
    if (bundle.message) {
      setFeedback({ tone: 'alert', scope: 'web', message: bundle.message })
      return
    }
    const fileName = `${safeStem(session.spec.title)}-interactive.html`
    triggerDownload(fileName, bundle.html, 'text/html;charset=utf-8')
    setFeedback({
      tone: 'status',
      scope: 'web',
      message: `Downloaded self-contained ${fileName} (zero CDN, ${bundle.pointCount} interactive points).`,
    })
  }
  const copyEmbedSnippet = async () => {
    if (!valid || webSummary?.message) return
    setBusy(true)
    setFeedback(null)
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Copying embed snippets to the clipboard is not supported in this browser.')
      }
      const bundle = buildWebBundle()
      if (bundle.message) {
        throw new Error(bundle.message)
      }
      await navigator.clipboard.writeText(bundle.embedSnippet)
      setFeedback({
        tone: 'status',
        scope: 'web',
        message: 'Copied zero-CDN interactive HTML+SVG embed snippet to clipboard.',
      })
    } catch (error) {
      setFeedback({
        tone: 'alert',
        scope: 'web',
        message: error instanceof Error ? error.message : 'Could not copy embed snippet.',
      })
    } finally {
      setBusy(false)
    }
  }
  const copyPng = async () => {
    if (!preview || preview.message || !valid) return
    setBusy(true)
    setFeedback(null)
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        throw new Error('Copying PNG images to the clipboard is not supported in this browser.')
      }
      const bytes = await svgToPngBytes(preview.svg, preview.width, preview.height, {
        scale,
        background: transparent ? null : undefined,
      })
      const buffer = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buffer).set(bytes)
      const blob = new Blob([buffer], { type: 'image/png' })
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      setFeedback({ tone: 'status', scope: 'static', message: 'Copied PNG to clipboard.' })
    } catch (error) {
      setFeedback({
        tone: 'alert',
        scope: 'static',
        message: error instanceof Error ? error.message : 'Could not copy PNG to clipboard.',
      })
    } finally {
      setBusy(false)
    }
  }
  const exportData = (format: 'csv' | 'json') => {
    if (session.table.columns.length === 0) return
    const stem = safeStem(session.spec.title)
    if (format === 'csv') {
      const fileName = `${stem}.csv`
      triggerDownload(fileName, serializeTableCsv(session.table), 'text/csv;charset=utf-8')
      setFeedback({ tone: 'status', scope: 'static', message: `Downloaded ${fileName}.` })
    } else {
      const fileName = `${stem}.json`
      triggerDownload(fileName, serializeTableJson(session.table), 'application/json;charset=utf-8')
      setFeedback({ tone: 'status', scope: 'static', message: `Downloaded ${fileName}.` })
    }
  }

  const stale = new Set(session.staleFigures)
  const orphans = new Set(session.orphanedFigures)
  const redrawing = async (which?: typeof session.figures) => {
    setBusy(true)
    try { await session.rerenderFigures(which) }
    finally { setBusy(false) }
  }
  const hasData = session.table.columns.length > 0
  const cvdFilterId = `purechart-cvd-${filterUid}`
  const activePaletteId =
    palette === 'monochrome' ? 'mono' : session.spec.chart.style.palette
  const altTextValue = customAltText ?? wcag?.altDescription ?? ''
  const visionLabel = VISION_OPTIONS.find(option => option.id === visionMode)?.label ?? ''
  const webBlocked = busy || !valid || !!webSummary?.message
  const staticBlocked = busy || !valid || !!preview?.message
  const feedbackFor = (scope: FeedbackScope) =>
    feedback?.scope === scope ? (
      <Feedback role={feedback.tone} data-tone={feedback.tone}>{feedback.message}</Feedback>
    ) : null

  return <Panel>
    <SectionCard aria-label="WCAG 2.2 accessibility bundle">
      <SectionHeader>
        <h3>WCAG 2.2 Accessibility</h3>
        {wcag ? (
          <StatusBadge data-tone={wcag.passes ? 'pass' : 'warn'} role="status">
            {wcag.passes
              ? 'AA Pass'
              : `${wcag.issues.length} ${wcag.issues.length === 1 ? 'issue' : 'issues'}`}
          </StatusBadge>
        ) : null}
      </SectionHeader>
      {wcag ? (
        <>
          <p>{wcag.summary}</p>
          {!wcag.passes ? (
            <IssueBox role="region" aria-label="Flagged WCAG contrast issues">
              <IssueHeading>Below WCAG 2.2 AA contrast</IssueHeading>
              <IssueList>
                {wcag.issues.slice(0, MAX_LISTED_ISSUES).map(issue => (
                  <IssueRow key={issue.id}>
                    <ContrastChip
                      aria-hidden="true"
                      style={{ backgroundColor: issue.background }}
                    >
                      <span style={{ backgroundColor: issue.foreground }} />
                    </ContrastChip>
                    <IssueCopy>
                      <strong>{issue.target}</strong>
                      <IssueRatio>
                        <span>Measured <b>{issue.ratio.toFixed(2)}:1</b></span>
                        <span>needs ≥ {issue.required.toFixed(1)}:1</span>
                      </IssueRatio>
                      <IssueCriterion>
                        SC {issue.criterion} {CRITERION_NAMES[issue.criterion] ?? ''}
                        {' · '}
                        {issue.role === 'graphic' ? 'graphical mark' : 'text'}
                      </IssueCriterion>
                    </IssueCopy>
                  </IssueRow>
                ))}
                {wcag.issues.length > MAX_LISTED_ISSUES ? (
                  <IssueMore>
                    +{wcag.issues.length - MAX_LISTED_ISSUES} more contrast{' '}
                    {wcag.issues.length - MAX_LISTED_ISSUES === 1 ? 'check' : 'checks'} below threshold
                  </IssueMore>
                ) : null}
              </IssueList>
              <PrimaryButton
                type="button"
                disabled={busy}
                onClick={() =>
                  applyAccessiblePalette(
                    DEFAULT_ACCESSIBLE_PALETTE_ID,
                    CHART_PALETTES[DEFAULT_ACCESSIBLE_PALETTE_ID].label,
                  )
                }
              >
                Auto-fix with PureScience Accessible palette
              </PrimaryButton>
            </IssueBox>
          ) : (
            <PassRow>
              <span>Graphical marks ≥ 3.0:1</span>
              <span>Labels ≥ 4.5:1</span>
              <span>Semantic SVG &amp; ARIA table ready</span>
            </PassRow>
          )}
        </>
      ) : null}
      {feedbackFor('wcag')}

      <SubGroup>
        <SubLabel id={`${filterUid}-palettes`}>High-contrast palettes (CVD-tested for lines/bars)</SubLabel>
        {cvdWarning ? (
          <Hint role="status">Pairwise colour-vision check on this chart: {cvdWarning}. Open Review to facet or fold series.</Hint>
        ) : null}
        <PaletteGrid role="group" aria-labelledby={`${filterUid}-palettes`}>
          {ACCESSIBLE_PALETTE_IDS.map(id => {
            const p = CHART_PALETTES[id]
            const active = activePaletteId === id
            return (
              <PaletteButton
                key={id}
                type="button"
                aria-pressed={active}
                $active={active}
                disabled={busy}
                onClick={() => applyAccessiblePalette(id, p.label)}
              >
                <PaletteName>{p.label}</PaletteName>
                <SwatchStrip aria-hidden="true">
                  {p.colors.slice(0, 6).map(color => (
                    <MiniSwatch key={color} style={{ backgroundColor: color }} />
                  ))}
                </SwatchStrip>
              </PaletteButton>
            )
          })}
        </PaletteGrid>
      </SubGroup>

      <SubGroup>
        <SelectField
          label="Color-vision preview"
          value={visionMode}
          options={VISION_OPTIONS}
          onChange={id => setVisionMode(id as VisionMode)}
        />
        {visionMode !== 'normal' ? (
          <Hint>The figure preview below simulates {visionLabel.toLowerCase()}. Exports are unaffected.</Hint>
        ) : null}
      </SubGroup>

      <AltTextField>
        <AltTextHeader>
          <label htmlFor={`${filterUid}-alt`}>Alt-text description (&lt;desc&gt;)</label>
          {customAltText !== null ? (
            <ResetLink type="button" onClick={() => setCustomAltText(null)}>
              Reset to auto
            </ResetLink>
          ) : null}
        </AltTextHeader>
        <AltTextarea
          id={`${filterUid}-alt`}
          aria-label="Alt-text description"
          aria-describedby={`${filterUid}-alt-meta`}
          rows={3}
          value={altTextValue}
          onChange={event => setCustomAltText(event.target.value)}
        />
        <Hint id={`${filterUid}-alt-meta`}>
          <Num>{altTextValue.length}</Num> characters · {customAltText === null ? 'auto-generated from data' : 'edited'}
        </Hint>
      </AltTextField>
    </SectionCard>

    <SectionCard aria-label="Zero-CDN interactive web export">
      <SectionHeader>
        <h3>Interactive web export</h3>
        <MetaPill>Zero CDN</MetaPill>
      </SectionHeader>
      <p>
        Self-contained responsive HTML + SVG with hover &amp; keyboard tooltips, series filter, ARIA data table, and print CSS — zero external scripts or stylesheets.
      </p>
      {webSummary && !webSummary.message ? (
        <MetaLine>
          <span><Num>{webSummary.pointCount}</Num> interactive points</span>
          <span><Num>{webSummary.seriesCount}</Num> series</span>
          <span><Num>{width} × {height}</Num> viewBox</span>
        </MetaLine>
      ) : null}
      <label>
        <input
          type="checkbox"
          checked={includeDataTable}
          onChange={e => setIncludeDataTable(e.target.checked)}
        />
        Include toggleable ARIA data table
      </label>
      <ActionRow>
        <PrimaryButton
          type="button"
          disabled={webBlocked}
          onClick={downloadInteractiveHtml}
        >
          Download HTML
        </PrimaryButton>
        <button
          type="button"
          disabled={webBlocked}
          onClick={() => void copyEmbedSnippet()}
        >
          Copy embed snippet
        </button>
      </ActionRow>
      <WideButton
        type="button"
        disabled={!valid || !!webSummary?.message}
        aria-expanded={showInteractivePreview}
        onClick={() => setShowInteractivePreview(open => !open)}
      >
        {showInteractivePreview ? 'Hide interactive preview' : 'Preview interactive bundle'}
      </WideButton>
      {showInteractivePreview && interactivePreviewBundle && !interactivePreviewBundle.message ? (
        <InteractiveFrame
          title="Interactive HTML export preview"
          sandbox="allow-scripts"
          srcDoc={interactivePreviewBundle.html}
        />
      ) : null}
      {feedbackFor('web')}
    </SectionCard>

    <SectionCard aria-label="Static figure and data export">
      <SectionHeader>
        <h3>Static figure &amp; data export</h3>
      </SectionHeader>
      <SelectField
        label="Export preset"
        value={presetId}
        options={PRESETS}
        onChange={id => {
          const preset = PRESETS.find(p => p.id === id)
          if (!preset) return
          setPresetId(preset.id)
          setDrafts({
            width: String(preset.width),
            height: String(preset.height),
            scale: String(preset.scale),
          })
        }}
      />
      <DimensionGrid>
        {(['width', 'height', 'scale'] as const).map(key => <label key={key} data-key={key}>{key === 'scale' ? 'PNG pixel scale' : `${key.charAt(0).toUpperCase() + key.slice(1)} (px)`}
          <input
            aria-label={`Export ${key}`}
            type="number"
            inputMode="numeric"
            value={drafts[key]}
            min={key === 'scale' ? 1 : key === 'width' ? 320 : 240}
            max={key === 'scale' ? 4 : 4096}
            step={1}
            onChange={event => {
              setDrafts(current => ({ ...current, [key]: event.target.value }))
            }}
          />
        </label>)}
      </DimensionGrid>
      <label><input type="checkbox" checked={transparent} onChange={e => setTransparent(e.target.checked)} /> Transparent background</label>
      <SelectField label="Colours" value={palette} options={[{ id: 'source', label: 'The chart’s own palette' }, { id: 'monochrome', label: 'One ink, for print' }]} onChange={id => setPalette(id as FigurePalette)} />
      {valid
        ? <p>PNG: <Num>{width * scale} × {height * scale}</Num> pixels. SVG &amp; interactive HTML remain scalable.</p>
        : <p>Enter valid dimensions (<Num>320–4096</Num> px) and scale (<Num>1–4</Num>).</p>}
      {!preview?.message && preview?.warnings.map(warning => <p role="status" key={warning}>{warning}</p>)}
      {visionMode !== 'normal' ? (
        <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none' }}>
          <defs>
            <filter id={cvdFilterId}>
              <feColorMatrix type="matrix" values={CVD_SVG_MATRICES[visionMode]} />
            </filter>
          </defs>
        </svg>
      ) : null}
      {!valid
        ? <p role="alert">Choose at least 320 × 240 (up to 4096 × 4096), scale 1–4, and no more than 40 million output pixels.</p>
        : preview?.message
          ? <p role="alert">{preview.message}</p>
          : <PreviewFrame>
              {visionMode !== 'normal' ? <PreviewTag>Simulating {visionLabel.split(' (')[0]}</PreviewTag> : null}
              <Preview aria-hidden="true" style={visionMode !== 'normal' ? { filter: `url(#${cvdFilterId})` } : undefined} dangerouslySetInnerHTML={{ __html: preview?.svg.replace(/^<\?xml[^>]*\?>\s*/, '') ?? '' }} />
            </PreviewFrame>}
      <ActionRow>
        <button type="button" disabled={staticBlocked} onClick={() => void exporting('svg')}>Export SVG</button>
        <button type="button" disabled={staticBlocked} onClick={() => void exporting('png')}>{busy ? 'Exporting…' : 'Export PNG'}</button>
        <button type="button" disabled={staticBlocked} onClick={() => void copyPng()}>Copy PNG</button>
      </ActionRow>
      <ActionRow>
        <button type="button" disabled={busy || !hasData} onClick={() => exportData('csv')}>Export CSV</button>
        <button type="button" disabled={busy || !hasData} onClick={() => exportData('json')}>Export JSON</button>
      </ActionRow>
      {feedbackFor('static')}
      <Hint>Saved documents export to their assets/figures folder. Unsaved standalone charts download to your computer.</Hint>
    </SectionCard>
    {session.figures.length ? <Figures aria-label="Figures drawn from this chart">
      <h4>Drawn into</h4>
      <p data-stale={session.staleFigures.length > 0 || undefined}>{orphans.size && !session.staleFigures.length ? 'No figures need redrawing.' : sayStale(session.staleFigures.length)}</p>
      <ul>
        {session.figures.map(figure => <li key={`${figure.collectionPath}/${figure.relativePath}`} data-stale={stale.has(figure) || undefined}>
          <span>{figure.relativePath.split('/').pop()}</span>
          <small>{figure.collectionPath.split('/').pop()} · <Num>{figure.width}×{figure.height}{figure.scale > 1 ? ` @${figure.scale}×` : ''}</Num>{figure.palette === 'monochrome' ? ' · one ink' : ''}{orphans.has(figure) ? ' · source chart removed' : stale.has(figure) ? ' · behind' : ''}</small>
          {!orphans.has(figure) ? <button type="button" disabled={busy} onClick={() => void redrawing([figure])}>Redraw</button> : null}
          <button type="button" disabled={busy} onClick={() => void session.forgetFigure(figure)} aria-label={`Stop tracking ${figure.relativePath}`}>Forget</button>
        </li>)}
      </ul>
      {session.staleFigures.length ? <button type="button" disabled={busy} onClick={() => void redrawing()}>{busy ? 'Redrawing…' : `Redraw ${session.staleFigures.length === 1 ? 'the figure that is' : `the ${session.staleFigures.length} figures that are`} behind`}</button> : null}
    </Figures> : null}
  </Panel>
}

/* ── Look ─────────────────────────────────────────────────────────────────────
   Chrome adapts to Light / Dark / Sepia through --n-* / --p-* / --purechart-* /
   --platform-colors-* only. The chart figure itself stays on light paper. */

const PAPER = '#fcfcfb'
const NARROW = '@media (pointer: coarse), (max-width: 768px)'

const Panel = styled(ChartPanel)`
  /* Every grid/flex child can shrink: the sidebar column never scrolls sideways. */
  > * { min-width: 0; }
  [role=alert] { color: var(--platform-colors-danger-text, var(--pure-danger-text, #a03930)); }
  :focus-visible { outline: 2px solid var(--p-text, var(--purechart-focus)); outline-offset: 2px; }
`

const Num = styled.span`
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const SectionCard = styled.section`
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--purechart-border);
  border-radius: var(--purechart-radius-panel);
  background: var(--purechart-panel-subtle);
  box-shadow: none;
  > * { min-width: 0; }
  ${enterprise} & {
    border-color: var(--n-line);
    border-radius: var(--pure-chrome-radius, 3px);
    background: var(--n-panel);
  }
  @media (max-width: 390px) {
    padding: 10px;
  }
`

const SectionHeader = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  min-width: 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--purechart-border-soft, var(--n-fence));
  h3 {
    min-width: 0;
    color: var(--purechart-text, var(--n-ink));
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: 0;
  }
`

/* A status keeps its word and its colour: outlined, ink-coloured words, a small square of the status. */
const StatusBadge = styled.span`
  --tone: var(--platform-colors-warning-text, #8a4b00);
  &[data-tone='pass'] { --tone: var(--platform-colors-success-text, #166534); }
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 2px 7px;
  border: 1px solid var(--tone);
  border-radius: 0;
  background: var(--n-sheet, var(--purechart-panel));
  color: var(--tone);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  &::before {
    content: '';
    flex: none;
    width: 7px;
    height: 7px;
    background: var(--tone);
  }
`

const MetaPill = styled.span`
  flex: none;
  padding: 2px 7px;
  border: 1px solid var(--purechart-border);
  border-radius: 0;
  background: var(--n-sheet, var(--purechart-panel));
  color: var(--purechart-muted);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
`

const IssueBox = styled.div`
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--purechart-border);
  border-left: 3px solid var(--platform-colors-warning-text, #8a4b00);
  border-radius: 0;
  background: var(--n-sheet, var(--purechart-panel));
`

const IssueHeading = styled.span`
  color: var(--platform-colors-warning-text, #8a4b00);
  font-size: 12px;
  font-weight: 600;
`

const IssueList = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
  min-width: 0;
`

const IssueRow = styled.li`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  min-width: 0;
  & + & {
    padding-top: 8px;
    border-top: 1px solid var(--purechart-border-soft, var(--n-fence));
  }
`

/* The measured pair, as it is drawn: the mark's colour on the figure's paper. */
const ContrastChip = styled.span`
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border: 1px solid var(--n-strong, var(--purechart-border));
  span {
    width: 10px;
    height: 10px;
  }
`

const IssueCopy = styled.div`
  display: grid;
  gap: 2px;
  min-width: 0;
  strong {
    color: var(--purechart-text, var(--n-ink));
    font-size: 12px;
    font-weight: 600;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
`

const IssueRatio = styled.span`
  display: flex;
  flex-wrap: wrap;
  gap: 0 8px;
  color: var(--purechart-text, var(--n-ink));
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  b { font-weight: 600; color: var(--platform-colors-warning-text, #8a4b00); }
  span + span { color: var(--purechart-muted); }
`

const IssueCriterion = styled.span`
  color: var(--purechart-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
`

const IssueMore = styled.li`
  color: var(--purechart-muted);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
`

const PassRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  padding: 7px 10px;
  border: 1px solid var(--purechart-border);
  border-left: 3px solid var(--platform-colors-success-text, #166534);
  background: var(--n-sheet, var(--purechart-panel));
  color: var(--purechart-text, var(--n-ink));
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
`

const PrimaryButton = styled.button`
  && {
    border-color: var(--pure-chrome-accent);
    background: var(--pure-chrome-accent);
    color: var(--pure-chrome-on-accent, #ffffff);
    font-weight: 600;
    line-height: 1.3;
    white-space: normal;
    text-wrap: balance;
  }
  &&:hover:not(:disabled) {
    filter: brightness(0.95);
  }
  ${enterprise} && {
    ${primaryLook}
    filter: none;
  }
  ${NARROW} {
    && { min-height: 44px; }
  }
`

const WideButton = styled.button`
  && { width: 100%; }
`

const SubGroup = styled.div`
  display: grid;
  gap: 6px;
  min-width: 0;
`

const SubLabel = styled.span`
  color: var(--purechart-text, var(--n-ink));
  font-size: 12px;
  font-weight: 500;
`

const Hint = styled.p`
  && {
    color: var(--purechart-muted);
    font-size: 11.5px;
    line-height: 1.45;
  }
`

const PaletteGrid = styled.div`
  display: grid;
  gap: 4px;
  min-width: 0;
`

/* Rows are square whether chosen or not, so choosing one never changes its shape. */
const PaletteButton = styled.button<{ $active: boolean }>`
  && {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 8px;
    width: 100%;
    min-height: 36px;
    padding: 6px 10px;
    border: 1px solid ${({ $active }) => ($active ? 'transparent' : 'var(--purechart-border)')};
    border-radius: 0;
    background: var(--n-sheet, var(--purechart-panel));
    box-shadow: none;
    color: var(--purechart-text, var(--n-ink));
    text-align: left;
  }
  &&:hover:not(:disabled) {
    background: var(--n-hover, var(--pure-chrome-hover));
  }
  ${({ $active }) => ($active ? `&& { font-weight: 600; }` : '')}
  && {
    ${({ $active }) => ($active ? selectedRow : '')}
  }
  ${NARROW} {
    && { min-height: 44px; }
  }
`

const PaletteName = styled.span`
  flex: 1 1 8em;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: inherit;
`

const SwatchStrip = styled.span`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding: 2px;
  background: ${PAPER};
  outline: 1px solid var(--purechart-border-soft, var(--n-fence));
`

const MiniSwatch = styled.span`
  width: 11px;
  height: 11px;
`

const AltTextField = styled.div`
  display: grid;
  gap: 6px;
  min-width: 0;
`

const AltTextHeader = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  min-width: 0;
  && > label {
    display: block;
    min-width: 0;
    color: var(--purechart-text, var(--n-ink));
    font-size: 12px;
    font-weight: 500;
  }
`

const ResetLink = styled.button`
  && {
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    color: var(--p-deep, var(--pure-chrome-accent));
    font-size: 11.5px;
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  &&:hover:not(:disabled) { background: transparent; color: var(--p-text, var(--pure-chrome-accent)); }
  ${NARROW} {
    && { min-height: 44px; padding: 0 4px; }
  }
`

const AltTextarea = styled.textarea`
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 72px;
  padding: 7px 9px;
  border: 1px solid var(--purechart-border);
  border-radius: var(--purechart-radius-control);
  background: var(--n-sheet, var(--purechart-panel));
  color: var(--purechart-text, var(--n-ink));
  font: inherit;
  font-size: 12.5px;
  line-height: 1.45;
  resize: vertical;
  &:focus-visible { outline: 2px solid var(--p-text, var(--purechart-focus)); outline-offset: 1px; }
  ${enterprise} & {
    border-color: var(--n-btn-line, var(--n-line));
    border-radius: var(--pure-chrome-radius, 3px);
  }
  ${NARROW} {
    font-size: 16px;
  }
`

const MetaLine = styled.p`
  && {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    color: var(--purechart-muted);
    font-size: 11.5px;
  }
`

const ActionRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  > button {
    flex: 1 1 110px;
    min-width: 0;
    white-space: normal;
    line-height: 1.3;
  }
  ${NARROW} {
    > button { min-height: 44px; }
  }
`

const InteractiveFrame = styled.iframe`
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: clamp(280px, 70vw, 420px);
  border: 1px solid var(--purechart-border);
  border-radius: 0;
  background: ${PAPER};
`

const DimensionGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 8px;
  min-width: 0;
  > label { min-width: 0; }
  > label[data-key='scale'] { grid-column: 1 / -1; }
  input { font-variant-numeric: tabular-nums; }
  @media (max-width: 300px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

const Feedback = styled.p`
  && {
    padding: 6px 10px;
    border: 1px solid var(--purechart-border);
    border-left: 3px solid var(--platform-colors-success-text, #166534);
    background: var(--n-sheet, var(--purechart-panel));
    color: var(--purechart-text, var(--n-ink));
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
  }
  &&[data-tone='alert'] {
    border-left-color: var(--platform-colors-danger-text, #a03930);
    color: var(--platform-colors-danger-text, #a03930);
  }
`

const Figures = styled.section`
  display: grid; gap: 6px; min-width: 0; padding-top: 8px; border-top: 1px solid var(--purechart-border);
  h4 { margin: 0; color: var(--purechart-text, var(--n-ink)); font-size: 12px; font-weight: 600; letter-spacing: 0; text-transform: none; }
  p[data-stale] { color: var(--platform-colors-warning-text, #8a4b00); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 8px; align-items: center; font-size: 13px; }
  li > span { min-width: 0; overflow-wrap: anywhere; }
  li small { grid-column: 1 / -1; color: var(--purechart-muted); }
  li[data-stale] span::before { content: ''; display: inline-block; width: 7px; height: 7px; margin-right: 6px; vertical-align: 1px; background: var(--platform-colors-warning-text, #8a4b00); }
`

const PreviewFrame = styled.div`
  position: relative;
  min-width: 0;
`

const PreviewTag = styled.span`
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 1;
  padding: 1px 6px;
  border: 1px solid #c8ccd2;
  background: ${PAPER};
  color: #14171a;
  font-size: 11px;
  font-weight: 500;
`

const Preview = styled.div`
  border: 1px solid var(--purechart-border);
  background: ${PAPER};
  svg { display: block; width: 100%; height: auto; pointer-events: none; }
`
