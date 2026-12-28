# Airloom v1 spec

Status: draft for review. Terms are defined in [GLOSSARY.md](../GLOSSARY.md).

## Goal

Learn what atproto makes possible by building a small del.icio.us-style app. One person runs it on localhost. It has three features: save links, see links from people you follow on Bluesky, and see which links are popular.

Out of scope for v1: private saves, Spaces, Atmosphere Groups, article text extraction, offline reading, deployment and the iOS app. The design keeps room for private saves and iOS where noted.

## What the network looks like

Measured 2026-12-25 from public records. About 5% of repos failed to load, URLs were only roughly normalized, and it was a holiday, so treat these as estimates.

| Saves from | Window | Saves | Accounts | URLs with 2+ accounts |
|---|---|---|---|---|
| Community bookmarks | 48 hours | 138 | 20 | 0 |
| Community bookmarks | 30 days | 1,284 | 80 | 18 |
| Community, Semble and Margin | 48 hours | 887 | 94 | 33 |
| Community, Semble and Margin | 7 days | 4,561 | 201 | 231 |

Two decisions follow. Popular reads Semble as well as community bookmarks, over 7 days instead of 48 hours. Margin is left out because it added little. The friends feed includes shares, because few Bluesky users save links in either format.

## Records

| Collection | Use | Access |
|---|---|---|
| `community.lexicon.bookmarks.bookmark` | Saves | Read, create, delete |
| `com.kipclip.annotation` | Saver's title, description, note | Read, create, update, delete |
| `network.cosmik.card` where `type` is `URL` | Saves from Semble | Read |
| `app.bsky.feed.post` | Shares | Read |
| `app.bsky.graph.follow` | Follow graph of signed-in accounts | Read |

Install the schemas from their publishers with `@atproto/lex`, and commit the result:

    npx lex install community.lexicon.bookmarks.bookmark com.kipclip.annotation network.cosmik.card

### Community bookmark

The key is a TID. `subject` (URI) and `createdAt` are required, `tags` is optional, and there is no title. Airloom writes exactly these fields. Other apps have added extra fields such as `title` and `$enriched`; Airloom ignores them.

### Annotation, and how it joins to a bookmark

An annotation is a separate record in the same account's repo. Its required `subject` is the AT URI of the bookmark, and it has optional `title`, `description`, `note`, `favicon` and `image`.

    at://did:plc:abc/community.lexicon.bookmarks.bookmark/3kxyz   subject: https://example.com/post
    at://did:plc:abc/com.kipclip.annotation/3kxyz                 subject: at://did:plc:abc/community.lexicon.bookmarks.bookmark/3kxyz
                                                                  title:   "My title"

Rules:

- **Write with the bookmark's record key.** kipclip looks annotations up by key, not by `subject`. In the live data 98% of annotations share their bookmark's key.
- **Read by `subject`.** If several annotations name one bookmark, prefer the one with the matching key, then the newest.
- **Ignore an annotation whose repo differs from its subject's repo.** Otherwise anyone could retitle someone else's save.
- Write one only when the user types a title or description. When both records are new, create them in one `applyWrites` call.
- When editing, change only the fields the user edited and keep the rest, since kipclip may have written them.
- When deleting a save, delete its annotation too, if one exists. Delete any under other keys as well.
- Before editing or deleting, read the records from the repo, since the index can be a moment behind another app. An edit fails if the annotation changed after it was read.
- If the only annotation is under another key, an edit copies it to the bookmark's key.
- kipclip also stores fetched page titles here, so an annotation title is not proof that a person typed it.

### Semble card

Read `content.url`, falling back to `url` if that is not a web link. Skip cards whose `type` is not `URL`. Semble's own page metadata is ignored, since page titles come from the page. `createdAt` is optional here; see Timestamps under Sync.

### Links in a post

Read links from two places: the external embed card (including one nested beside a quoted post) and link facets in the text. Then:

- Each distinct normalized URL in the post is one share. A card and a facet for the same URL count once.
- Skip replies, reposts, links inside a quoted post, and links to `bsky.app` or the GIF hosts Bluesky embeds (Tenor, Giphy and Klipy).
- A post update replaces all of that post's shares. A post delete removes them all.

## Data model

Two SQLite files. `index.db` can be deleted and rebuilt at any time. `auth.db` cannot.

**index.db**

| Table | Columns |
|---|---|
| `account` | `did` PK, `handle`, `pds_url`, `status` |
| `link` | `id` PK, `normalized_url` unique, `page_title`, `page_description`, `fetch_status`, `fetched_at` |
| `save` | `record_uri` PK, `did`, `link_id`, `source`, `original_url`, `tags` (JSON), `created_at`, `indexed_at`, `space_uri` |
| `annotation` | `record_uri` PK, `did`, `subject_uri`, `title`, `description`, `note`, `created_at` |
| `share` | `record_uri` and `link_id` as a joint PK, `did`, `original_url`, `created_at`, `indexed_at` |
| `follow` | `record_uri` PK, `follower_did`, `subject_did` |
| `circle_read` | `did` and `collection` as a joint PK: whose follows and posts have been read |
| `sync_cursor` | `stream` PK, `seq`, `updated_at` |
| `backfill_failure` | `did` and `collection` as a joint PK, `error`, `failed_at`, `attempts`, `retry_at` |

**Changing a layout.** Each file's layout is a list of SQL steps in code, and its `user_version` records the last one applied. A new file runs the whole list and an old one runs the rest, before anything is served. They run in one transaction, so a failure leaves the file as it was.

- Add a step for any change that SQL alone can make. This keeps page titles, and saves from repos that can't be read today.
- If a change to `index.db` needs records read again, rebuild it: fold the steps into one with a higher `first` version. Older files are then rebuilt on the next start. The same shortens a list that has grown long.
- Steps only go forward. A file newer than the code, as after switching branches, is refused and left alone.
- `auth.db` can only ever be migrated. It is copied first, with the same permissions, to `auth.db.before-upgrade.db`. The next start that has nothing to upgrade deletes the copy, since it holds live tokens.

**auth.db**: OAuth state, OAuth sessions keyed by DID, and browser sessions. Browser tokens are stored hashed. Only one process may open it, because an OAuth refresh token works once.

Notes:

- `share` needs the joint key because one post can hold several links. Every other record table is keyed on record URI alone.
- `annotation` has no foreign key to `save`, because either can arrive first.
- `space_uri` is null for public records, which is every record in v1. In Spaces each record lives in exactly one space and the space controls access, so this says more than a public/private flag. Every query that serves public data filters on `space_uri IS NULL` from the start.
- `follow` keeps `record_uri` because a delete event identifies an unfollow only by its record.

## Sync

Everything runs in one Node process using `@bsky/jetstream` against the v2 instances.

**Two subscriptions, each with its own cursor.** Jetstream applies collection and account filters together, so one subscription cannot express both.

1. Saves: the bookmark, annotation and Semble card collections, from every account.
2. Circle: posts and follows, limited to signed-in accounts and the accounts they follow. When that set changes, stop the stream, read what is missing, and resume from the same cursor with a new filter, so an old listing never overwrites a newer event.

The account filter goes in the URL, and the hosted instances refuse one that is too long: 180 accounts worked and 200 got HTTP 414. The documented cap of 10,000 accounts is out of reach. Past about 165 accounts, read everyone's posts and follows and filter here. Measured on 2026-12-26, that is about 60 events and 44 KB a second, and 1% of a CPU.

**Backfill.** Record the current cursor first, then list, then stream from that cursor so nothing falls in the gap.

1. For the three save collections (bookmark, annotation, Semble card), find repos with `com.atproto.sync.listReposByCollection` on the relay `https://relay1.us-west.bsky.network`, then read each from its own PDS with `com.atproto.repo.listRecords`.
2. For each signed-in account, read its follows, then each followed account's posts from the last 30 days.

Step 2 runs whenever someone joins the circle, not just in a rebuild: at sign-in, and on a new follow. `circle_read` records who has been read, so a restart carries on where it stopped. A rebuild reads the circle again too. On 2026-12-26, 740 followed accounts took about 40 seconds. Follows of deleted accounts are common, and show up as failures saying the repo could not be found.

**Finding an account's PDS and handle.** Fetch the DID document: `https://plc.directory/<did>` for `did:plc`, or `https://<host>/.well-known/did.json` for `did:web`. The PDS is the service whose id ends in `#atproto_pds`, and the handle is the `at://` entry in `alsoKnownAs`. A handle is only a claim until it resolves back to the same DID, so show the DID when it doesn't. Identity events on the stream trigger a refresh.

**Failed repos.** About 5% failed when measured. Try each repo up to three times with increasing delays, then store it in `backfill_failure` and carry on. Do not repeat a request the host rejected with a 4xx. When a host answers 429, wait as long as its `Retry-After` asks: up to 5 minutes in a rebuild, but only 10 seconds elsewhere, because waiting holds up the stream. An account its PDS reports as inactive is not a failure; store its status instead. If the PDS can't say, ask the relay with `com.atproto.sync.getRepoStatus`: "Could not find repo" can mean the account was deleted or that it moved. Believe the relay only when it says deleted, deactivated, suspended or taken down, since its other statuses are about its own trouble keeping up. Ask it one question at a time, and leave it alone for a minute if it doesn't answer: after 31 lookups at once, both of Bluesky's relays stopped accepting connections from here, though their status page showed no trouble. A permanently deleted identity isn't a failure either, though the relay goes on listing it. Drop deleted accounts, as for a delete event.

Retry a stored failure after an hour, doubling with each failure in a row up to a week, and never give up. This happens while the server runs, and a restart doesn't bring it forward. The stream stops for a retry and then resumes from its cursor, so an old listing never overwrites a newer event. Clear a failure on success. Backfill, rebuild and the CLI report all print how many are outstanding, so a rebuild never loses saves silently.

**Restart.** Resume from the stored cursor. Bluesky's hosted instances keep only 36 hours, so if the cursor is older, run a rebuild instead. Also rebuild if Jetstream refuses the cursor or says it is beyond the newest event (`FutureCursor`), since the client would then drop every event as already seen. Sequence numbers belong to one Jetstream host, so the cursor's name includes the host, and changing hosts causes a rebuild. The saves cursor is written only when a backfill finishes, so an interrupted one starts over. If only the circle's cursor is bad, only the circle is read again. Archive replay would also work, but it needs an API token and this dataset is small.

**Rebuild.** `npm run rebuild` deletes `index.db` and runs the backfill. This is for recovery, not for ordinary layout changes; see Data model. It opens `auth.db` read-only, to learn whose circle to read. Page titles are fetched again as needed.

**Deletes and account status.** Record deletes remove rows. A deleted account loses all its rows. A deactivated, suspended or taken-down account keeps its rows but is hidden from every query until it is active again. Read its repo again when it returns, because a rebuild while it was away could not.

**Broken streams.** A `sync` event means Jetstream lost track of a repo. If we know the account, list its save collections again and drop the rows that are gone.

**Shares are kept for 30 days**, live and after a rebuild. They are dropped sooner if nobody signed in follows the account any more. Saves are kept indefinitely.

**Timestamps.** `created_at` comes from the client and can be wrong. If it is missing, which Semble allows, or not a valid datetime, use the time encoded in the record key (a TID), and skip the record if that fails too. Never fall back to the time we read it, or a backfill would make old saves look new. For ranking and sorting, use the earlier of `created_at` and `indexed_at`.

## URL normalization

One pure function with a table of test cases. It only groups links; people are always sent to an original URL.

- Accept `http` and `https` only. Skip anything else.
- Treat `http` and `https` as the same, lowercase the host, and drop a leading `www.`, default ports and a trailing slash.
- Drop known tracking parameters (`utm_*`, `fbclid`, `gclid` and similar). Keep all others, in order.
- Drop the fragment unless it looks like a route (`#/` or `#!`).

## Titles

A save shows the saver's title, then the page title, then the URL. Popular shows the page title, then the URL. It never shows a saver's title, because that would let one account relabel a link for everyone.

Fetch page titles lazily, for links that are about to be displayed. Backfill brings in thousands of links that nobody will look at.

- Use the page's `og:title`, then its `<title>`. The first usually leaves out the site's name.
- The API waits up to a second for missing titles, so that most lists arrive complete and titles rarely change on screen. After that it answers with what it has and sets `titlesPending`, so a slow page never holds up the list. The client asks again until that is false. Fetching 24 pages at once, but only 8 from any one site, about 80–90% of the titles in a list from many sites arrived within the second when measured. With 8 in all it was under half. A page for one slow site still fills in as you watch.
- Use only pages that answer 200, since error and bot-check pages have titles of their own. Leave a failed page alone for a day.

## Popular

For each link, take each account's most recent save in the last 7 days. Each account contributes `0.5 ^ (age in hours / 48)`. Sum these, require at least two accounts, and sort descending. An account that saved a link through both sources counts once. Window, half-life and minimum are constants in one file. Show the top 50, and link each to the original URL from its most recent save.

The page is a loom. Each link is a thread across the window with a dot per account, so you can see why it ranks where it does, and the two most recent accounts are named under the title. Opening a thread lists every account and when it saved the link. This is a starting point, chosen from four layouts on the `prototype/popular-layout` branch.

## The viewer's saves

Newest first, from both sources. An account can save the same link again, and each save stands alone: the page may have changed, and a fresh save returns it to the top. Popular still counts the account once, at its latest save. The grouping of URLs is too rough a guess to refuse a write over.

Airloom only reads Semble cards, since they also belong to Semble collections. Each one links to its page on Semble, where it can be managed.

## Friends feed

Saves and shares by accounts the viewer follows, newest first, grouped by link. Each entry names an account once and says whether it saved the link, posted it or both. "Posted" links to the Bluesky post. Repeat saves and shares collapse to the latest of each. The viewer's own saves and shares are left out. Like Popular, it shows the page title and never a saver's.

One busy account must not bury the rest, so each account gets its newest three links a day (in UTC), and the last of those carries a line such as "12 more from @name" that opens the others in place. A link from two or more followed accounts is always shown and doesn't count toward anyone's three. Folding by day still works when two busy accounts take turns, where collapsing runs of links would not. A cursor holds the time its first page was read, and later pages ignore anything newer, so new links can't move others in or out of a fold between pages. A domain's Friends list isn't folded.

While the followed accounts are still being read, the page shows what it has and how far along it is.

## Domains and accounts

Every link shows its title, which opens the page, and beside it its domain, which opens the domain's page. The domain stays visible everywhere, even on its own page, because it says where a link comes from. Every account name opens that account's page.

**A domain** has up to three lists, with a count for each: everyone's saves, saves and shares by accounts the viewer follows, and the viewer's own saves. It opens on the list the viewer came from, or if that is empty, the first that isn't. Most domains have only one saved link. Signed-out viewers see only the first list.

- "Everyone" leaves out shares, since we hold them only for accounts that signed-in people follow. So "Friends" can have links that "Everyone" does not.
- "You" is the same list as Your saves, narrowed to the domain, so saves can be edited there. A link saved twice counts twice.
- A domain is an exact host without its `www.`, whatever the port. That suits `someone.substack.com` but mixes unrelated people on `github.com`.

**An account** has one list: its saves, plus its shares if the viewer follows it. The page can be opened by handle or DID.

Both show page titles, never another account's saver's title.

## Auth and writes

The backend holds all OAuth tokens. The browser gets an HTTP-only session cookie and never sees them. Any atproto account can sign in.

- `@atproto/oauth-client-node` with the localhost development client: `client_id` origin `http://localhost`, redirect to `127.0.0.1`, public client.
- Open the app at `http://127.0.0.1`, not `localhost`. The callback lands on `127.0.0.1`, and a cookie set on one is not sent to the other.
- Scopes ([permission spec](https://atproto.com/specs/permission)): `atproto`, `repo:community.lexicon.bookmarks.bookmark?action=create&action=delete` and `repo:com.kipclip.annotation`. The last grants create, update and delete.
- State-changing requests must have a matching `Origin` header.
- Starting a sign-in sets a short-lived cookie that the callback must match, so a link can't sign you in to someone else's account.
- Sign-ins last 14 days, the atproto spec's limit for public clients. If the account's server ends the session sooner, the browser is signed out too.

**Write allowlist.** `WRITE_ALLOWLIST` lists the DIDs the server may write to, and defaults to empty. All writes go through one function that checks it. During development it holds only a test account. An account off the list can sign in and look, and the page says why it can't save.

**What changes later**

| | Localhost | Deployed | iOS |
|---|---|---|---|
| Client | Virtual localhost client | Hosted client metadata over HTTPS | Uses the deployed backend |
| Authentication | Public client | Confidential client with a signing key and JWKS | Same as deployed |
| Sign-in lasts | 14 days, the spec's limit for a public client | No fixed limit. Each refresh token up to 180 days | Same as deployed |
| Caller's credential | Cookie | Cookie | App session token, sent as a header |

Only the auth module knows about these differences. Routes ask it for the current DID and nothing else.

## API

JSON only, all under `/api`. The web app has no other way in, so iOS can use the same routes.

| Route | Purpose |
|---|---|
| `GET /api/popular` | Popular links. 503 with `index_not_ready` during a rebuild |
| `GET /api/feed` | Friends feed, 50 links at a time |
| `GET /api/saves` | The viewer's saves, newest first, 50 at a time. `?domain=` narrows them |
| `GET /api/domains/:domain` | The domain's lists, with counts, and which to open given `?list=` |
| `GET /api/domains/:domain/links` | One list, 50 links at a time: `?list=everyone` or `friends` |
| `GET /api/accounts/:account` | An account's links by handle or DID, 50 at a time |
| `POST /api/saves` | Save a link: URL, optional tags, title, description. |
| `PATCH /api/saves/:rkey` | Edit the saver's title or description |
| `DELETE /api/saves/:rkey` | Delete a community save and its annotation |
| `GET /api/me`, `POST /api/login`, `GET /api/oauth/callback`, `POST /api/logout` | Session |

After a successful write, update `index.db` immediately. The same event arriving on the stream is then a no-op.

## Untrusted input

- Read records leniently. Check only the fields we use, treat a bad one as missing, and skip a record only when what is left can't make a save or an annotation. Many real records break their lexicon in ways that don't matter here, such as a Semble card with a malformed image URL or no `$type` on its `content`. Records we write must still pass full validation.
- Render only `http` and `https` links. Render titles, descriptions, notes and tags as plain text.
- All server-side requests to addresses that come from the network go through one guarded fetch. That covers web pages, `did:web` documents, handle lookups, and PDS hosts, since anyone can put any URL in a DID document.
- Guarded fetch resolves the host, rejects private, loopback and link-local addresses, connects to the address it checked, repeats this on each redirect (3 at most), and limits time to 5 seconds. Requests that can carry credentials, such as OAuth and writes, never follow a redirect and get 30 seconds, because giving up on a write leaves us unsure whether it happened. Page fetches accept only HTML and stop at 1 MB, after decompression. They use what arrived by then, since the title is near the top and many pages are larger.

## Stack

Node 24, TypeScript, Hono, React with Vite, SQLite through `better-sqlite3`, and `@atproto/lex` for lexicon types. One package with `server/`, `web/` and `shared/`. Avoid `@atproto/api` in new code; Bluesky's own SDK has moved to `@atproto/lex`.

## Milestones

Stop after each one and show how to verify it.

1. **Ingest.** The saves subscription, guarded fetch, backfill, rebuild, and a CLI that lists recent saves and reports data volume. Done when a rebuild from an empty database matches a second rebuild apart from live changes, a restart resumes from its cursor, a deleted record disappears, failed repos are reported, and guarded fetch rejects private addresses in tests.
2. **Popular.** Endpoint and page, with title fetching. Done when the page shows links with at least two accounts each, and page fetches obey the size and content-type limits in tests.
3. **Sign in and save.** Sign in, save, edit a title, delete. Done when a test account's save appears in kipclip with its title, and a write to an account off the allowlist is refused. Needs a test account first.
4. **Friends feed.** Follows, shares and the page. Done when a post with two links yields two entries, and an unfollow removes that account's links.

## Later

Ideas to come back to, undecided:

- Suggest accounts while a handle is typed at sign-in.
- One box that searches your saves and saves a link. It says when you already saved it, and still lets you.
