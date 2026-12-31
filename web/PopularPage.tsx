import { type MouseEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { type Me, POPULAR_IN_PAGE, type PopularLink, type PopularResponse } from '../shared/api.ts'
import { hostOf, withoutScheme } from './links.ts'
import { LinkDetail, LinkPanel } from './LinkPanel.tsx'
import { AccountName, domainPath } from './names.tsx'
import { SaveButton, type Saving, useSaving } from './SaveButton.tsx'
import { SaveEditor } from './SaveEditor.tsx'
import { linkToSave, type SignInReason } from './SignIn.tsx'
import { TITLES_POLL_MS, useGet } from './usePages.ts'
import { Week } from './Week.tsx'
import { WIDE } from './wide.ts'

const NAMES_SHOWN = 2

const pollAfter = ({ titlesPending }: PopularResponse) => (titlesPending ? TITLES_POLL_MS : null)

const inPage = readFromPage()

/** The list that came inside the page, or null. Only a signed-out visitor gets one. */
function readFromPage(): PopularResponse | null {
  // Going back can bring up an old copy of the page, perhaps from before signing in.
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  const text = document.getElementById(POPULAR_IN_PAGE)?.textContent
  return text && navigation?.type !== 'back_forward' ? (JSON.parse(text) as PopularResponse) : null
}

/** What signing in is for. The blocks are in the colours the list then gets. */
function Pitch({ onSignIn }: { onSignIn: () => void }) {
  return (
    <section className="pitch" aria-labelledby="pitch">
      <div>
        <h2 id="pitch">See what people you follow are saving</h2>
        <ul>
          <li className="followed"><span className="block" /><span><b>Friends:</b> read the links they save and post, with their comments.</span></li>
          <li className="you"><span className="block" /><span><b>Your saves:</b> keep links in your own account. They’re public.</span></li>
        </ul>
      </div>
      <button className="pill" onClick={onSignIn}>Sign in with Bluesky</button>
    </section>
  )
}

export function PopularPage({ me, isSignedIn, onSignIn }: { me: Me | null; isSignedIn: boolean; onSignIn: (reason: SignInReason) => void }) {
  const { data, message, reload } = useGet<PopularResponse>('/api/popular', pollAfter, inPage)
  const saving = useSaving(me, reload, onSignIn)
  return (
    <main>
      {!isSignedIn && <Pitch onSignIn={() => onSignIn({})} />}
      <div className="heading">
        <h1>Popular this week</h1>
        {me?.account && (
          <p className="key">
            <span className="you"><span className="block" />You</span>
            <span className="followed"><span className="block" />People you follow</span>
            <span className="other"><span className="block" />Everyone else</span>
          </p>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {!data && !message && <p role="status">Loading…</p>}
      {data?.links.length === 0 && <p>No two people have saved the same link this week.</p>}
      {data && data.links.length > 0 && <Links links={data.links} windowDays={data.windowDays} saving={saving} />}
      <SaveEditor saving={saving} />
    </main>
  )
}

interface LinksProps {
  links: PopularLink[]
  windowDays: number
  saving: Saving
}

/** The ranked links. A wide screen shows the selected one in a panel; a narrow one opens it in place. */
function Links({ links, windowDays, saving: { save, ...rest } }: LinksProps) {
  const wide = useSyncExternalStore(onWidthChange, () => WIDE.matches)
  const [picked, setPicked] = useState(linkToSave)
  const saving: Saving = {
    ...rest,
    save: (url) => {
      setPicked(url) // which offers to add a note
      return save(url)
    },
  }
  const [order] = useState(() => links.map(({ url }) => url))
  // Saving a link raises its rank. Keep the first order, so nothing moves under the pointer.
  const place = ({ url }: PopularLink) => (order.includes(url) ? order.indexOf(url) : order.length)
  const inOrder = links.toSorted((a, b) => place(a) - place(b))
  const selected = links.find(({ url }) => url === picked) ?? (wide ? inOrder[0]! : null)
  return (
    <div className="columns">
      <ol className="links">
        {inOrder.map((link) => (
          <Row
            key={link.url}
            link={link}
            windowDays={windowDays}
            saving={saving}
            selected={link === selected}
            opensInPlace={!wide}
            onPick={() => setPicked(link === selected && !wide ? null : link.url)}
          />
        ))}
      </ol>
      {wide && selected && <LinkPanel key={selected.url} link={selected} windowDays={windowDays} saving={saving} />}
    </div>
  )
}

function onWidthChange(changed: () => void) {
  WIDE.addEventListener('change', changed)
  return () => WIDE.removeEventListener('change', changed)
}

interface RowProps {
  link: PopularLink
  windowDays: number
  saving: Saving
  selected: boolean
  opensInPlace: boolean
  onPick: () => void
}

function Row({ link, windowDays, saving, selected, opensInPlace, onPick }: RowProps) {
  const { url, savers } = link
  const title = link.pageTitle ?? withoutScheme(url)
  const domain = hostOf(url)
  const fresh = saving.isFresh(url)
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (url === linkToSave) row.current?.scrollIntoView({ block: 'center' })
  }, [url])
  function pickFromRow(event: MouseEvent<HTMLElement>) {
    if (!(event.target as Element).closest('a, button')) onPick()
  }
  return (
    <li ref={row} className={selected ? 'selected' : undefined}>
      <div className="row" onClick={pickFromRow}>
        <button
          className="week"
          aria-label={`Saved by ${savers.length}. Show who saved ${title}`}
          {...(opensInPlace ? { 'aria-expanded': selected } : { 'aria-pressed': selected })}
          onClick={onPick}
        >
          <Week savers={savers} windowDays={windowDays} fresh={fresh} />
        </button>
        <div className="words">
          <a className={`title ${sizeOf(savers.length)}`} href={url}>{title}</a>
          <p><a className="domain" href={domainPath(domain, 'everyone')}>{domain}</a> <SavedBy link={link} /></p>
        </div>
        <SaveButton link={link} saving={saving} />
      </div>
      {saving.failed?.url === url && <p role="alert">{saving.failed.message}</p>}
      {selected && opensInPlace && <LinkDetail link={link} windowDays={windowDays} saving={saving} />}
    </li>
  )
}

/** Bigger titles for links more people saved. */
function sizeOf(savers: number): string {
  return savers >= 5 ? 'large' : savers >= 3 ? 'medium' : 'small'
}

/** Names only people the viewer knows: "saved by you, @june.example, and 4 more". */
function SavedBy({ link: { savers } }: { link: PopularLink }) {
  const you = savers.some(({ relation }) => relation === 'you')
  const named = savers.filter(({ relation }) => relation === 'followed').slice(0, NAMES_SHOWN)
  const known = named.length + (you ? 1 : 0)
  const others = savers.length - known
  if (!you && named.length === 0) return <>saved by {savers.length} people</>
  return (
    <>
      <span className="lead">saved by </span>
      {you && 'you'}
      {named.map((saver, i) => (
        <span key={saver.did}>{(you || i > 0) && ', '}<AccountName account={saver} /></span>
      ))}
      {others > 0 && `${known > 1 ? ',' : ''} and ${others} more`}
    </>
  )
}
