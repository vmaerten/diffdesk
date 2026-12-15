import { Fragment, type ReactNode } from 'react'
import type { ServedHunk, ServedWalkthrough, WalkthroughStop } from '../../src/types.ts'
import Icon from './Icon.tsx'
import type { StopMarker } from './useReviewDiff.tsx'

const RISK_LABELS = {
  low: 'Low risk',
  medium: 'Medium risk',
  high: 'High risk',
  critical: 'Critical risk',
} as const

/** Every stop of a walkthrough, in reading order across its chapters. */
export const stopsOf = (walkthrough: ServedWalkthrough | null): WalkthroughStop[] =>
  walkthrough?.chapters.flatMap((chapter) => chapter.stops) ?? []

/** The guide allows inline code between backticks and nothing else. */
function Prose({ text }: { text: string }) {
  return (
    <>
      {text
        .split('`')
        .map((part, i) =>
          i % 2 === 1 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>,
        )}
    </>
  )
}

function HunkRef({ hunk }: { hunk: ServedHunk }) {
  const id = hunk.at?.id ?? hunk.id
  const name = id.slice(id.lastIndexOf('/') + 1)
  return hunk.at ? (
    <span className="walkthrough-ref" title={hunk.note ? `${id}: ${hunk.note}` : id}>
      {name}
    </span>
  ) : (
    <span className="walkthrough-ref gone" title={`${id} is no longer in this diff`}>
      {name}
    </span>
  )
}

/**
 * The current stop above its first hunk: what it changes and why, read beside the
 * code. Its other hunks carry the label alone.
 */
export function WalkthroughStopCard({
  marker,
  onStep,
}: {
  marker: StopMarker
  onStep: (by: number) => void
}) {
  const label = `Stop ${marker.index + 1} of ${marker.total}`
  if (!marker.first)
    return (
      <div className="walkthrough-marker">
        <span className="walkthrough-marker-label">{label}</span>
        <span className="walkthrough-marker-title">{marker.stop.title.replaceAll('`', '')}</span>
        {marker.hunk.note && (
          <span className="walkthrough-note-text">
            <Prose text={marker.hunk.note} />
          </span>
        )}
      </div>
    )
  return (
    <div className="walkthrough-marker walkthrough-card">
      <div className="walkthrough-card-top">
        <span className="walkthrough-marker-label">{label}</span>
        <span className="walkthrough-card-chapter">{marker.chapter}</span>
        <button
          className="icon-button"
          type="button"
          aria-label="Previous stop"
          title="Previous stop (p)"
          disabled={marker.index <= 0}
          onClick={() => onStep(-1)}
        >
          <Icon name="chevron-left" />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Next stop"
          title="Next stop (n)"
          disabled={marker.index >= marker.total - 1}
          onClick={() => onStep(1)}
        >
          <Icon name="chevron-right" />
        </button>
      </div>
      <h3 className="walkthrough-marker-title">
        <Prose text={marker.stop.title} />
      </h3>
      <p className="walkthrough-summary">
        <Prose text={marker.stop.summary} />
      </p>
      {marker.stop.prose && (
        <p className="walkthrough-prose">
          <Prose text={marker.stop.prose} />
        </p>
      )}
      {marker.hunk.note && (
        <p className="walkthrough-hunk-note">
          <Prose text={marker.hunk.note} />
        </p>
      )}
      {marker.stop.hunks.length > 1 && (
        <div className="walkthrough-refs">
          {marker.stop.hunks.map((hunk) => (
            <HunkRef key={hunk.id} hunk={hunk} />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The branch's walkthrough beside the diff, as a table of contents: one line per
 * stop. The current stop's text sits in the diff, above its code.
 */
export default function WalkthroughPanel({
  open,
  tabs,
  walkthrough,
  current,
  read,
  onStop,
  onStep,
  generating,
  onGenerate,
  onClose,
}: {
  open: boolean
  tabs: ReactNode
  walkthrough: ServedWalkthrough | null
  current: number
  read: ReadonlySet<number>
  onStop: (index: number) => void
  onStep: (by: number) => void
  /** The agent writing a walkthrough of this branch. */
  generating?: string
  /** Opens Generate Walkthrough; absent while generation is off in Settings. */
  onGenerate?: () => void
  onClose: () => void
}) {
  const stops = stopsOf(walkthrough)
  let index = 0
  return (
    <aside
      className="comments-panel inline walkthrough-panel"
      aria-label="Walkthrough"
      hidden={!open}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <div className="comments-panel-head">
        {tabs}
        <button className="icon-button" type="button" aria-label="Close panel" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {!walkthrough ? (
        <div className="comments-empty walkthrough-empty">
          <h3>No walkthrough yet</h3>
          {generating ? (
            <p role="status">
              <span className="install-spinner" aria-hidden="true" /> {generating} is writing one…
            </p>
          ) : (
            onGenerate && (
              <button type="button" className="button primary" onClick={onGenerate}>
                Generate Walkthrough…
              </button>
            )
          )}
          <p>
            Ask the agent that wrote the change for a tour of it. It learns how with the first
            command, then cites hunks and saves the tour:
          </p>
          <pre>
            diffdesk walkthrough guide{'\n'}diffdesk walkthrough hunks{'\n'}diffdesk walkthrough set
            tour.json
          </pre>
          <p>
            Press <kbd>r</kbd> to show it once saved.
          </p>
        </div>
      ) : (
        <>
          <div className="walkthrough-body">
            <div className="walkthrough-head">
              <h3>{walkthrough.title}</h3>
              {walkthrough.focus && (
                <p>
                  <Prose text={walkthrough.focus} />
                </p>
              )}
              {walkthrough.risk && (
                <span className="walkthrough-risk" data-risk={walkthrough.risk}>
                  {RISK_LABELS[walkthrough.risk]}
                </span>
              )}
              {walkthrough.facts.length > 0 && (
                <ul className="walkthrough-facts">
                  {walkthrough.facts.map((fact, i) => (
                    <li key={i}>
                      <Prose text={fact} />
                    </li>
                  ))}
                </ul>
              )}
              <div className="walkthrough-meta">
                By {walkthrough.author} · {walkthrough.createdAt.slice(0, 10)} · {walkthrough.range}
                {walkthrough.workingTree && ' with the working tree'}
                {generating && ` · ${generating} is writing a new one…`}
                {onGenerate && !generating && (
                  <button type="button" className="link-button" onClick={onGenerate}>
                    Generate again…
                  </button>
                )}
              </div>
            </div>
            {walkthrough.stale ? (
              <p className="walkthrough-note" role="status">
                Half its hunks or more are gone from this diff: ask for a new walkthrough.
              </p>
            ) : (
              walkthrough.elsewhere && (
                <p className="walkthrough-note" role="status">
                  Written for another comparison; its hunks were found by their content.
                </p>
              )
            )}
            {walkthrough.chapters.map((chapter, c) => (
              <section key={c} className="walkthrough-chapter" aria-label={chapter.title}>
                <h4>{chapter.title}</h4>
                {chapter.stops.map((stop) => {
                  const i = index++
                  const gone = stop.hunks.some((hunk) => !hunk.at)
                  return (
                    <button
                      key={i}
                      type="button"
                      className="walkthrough-stop"
                      aria-current={i === current ? 'step' : undefined}
                      data-read={read.has(i) || undefined}
                      title={stop.title}
                      onClick={() => onStop(i)}
                    >
                      <span className="walkthrough-number">{read.has(i) ? '✓' : i + 1}</span>
                      <span className="walkthrough-stop-title">
                        {stop.title.replaceAll('`', '')}
                      </span>
                      {gone && <span className="walkthrough-changed">Changed</span>}
                      <span className="walkthrough-count">{stop.hunks.length}</span>
                    </button>
                  )
                })}
              </section>
            ))}
            {(walkthrough.support.length > 0 || walkthrough.uncited.length > 0) && (
              <div className="walkthrough-support">
                {walkthrough.support.map((aside, i) => (
                  <p key={i}>
                    {aside.note} · {aside.hunks.length}{' '}
                    {aside.hunks.length === 1 ? 'hunk' : 'hunks'} off the path
                  </p>
                ))}
                {walkthrough.uncited.length > 0 && (
                  <p title={walkthrough.uncited.join('\n')}>
                    {walkthrough.uncited.length}{' '}
                    {walkthrough.uncited.length === 1 ? 'hunk' : 'hunks'} not in the walkthrough
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="walkthrough-foot">
            <span className="walkthrough-progress">
              <span className="walkthrough-bar">
                <i style={{ width: `${(100 * read.size) / Math.max(stops.length, 1)}%` }} />
              </span>
              {read.size}/{stops.length} read
            </span>
            <button
              className="icon-button"
              type="button"
              aria-label="Previous stop"
              title="Previous stop (p)"
              disabled={current <= 0}
              onClick={() => onStep(-1)}
            >
              <Icon name="chevron-left" />
            </button>
            <button
              className="icon-button"
              type="button"
              aria-label="Next stop"
              title="Next stop (n)"
              disabled={current >= stops.length - 1}
              onClick={() => onStep(1)}
            >
              <Icon name="chevron-right" />
            </button>
          </div>
        </>
      )}
    </aside>
  )
}
