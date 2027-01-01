# Strandline v1 spec

Status: draft for review. Terms are defined in [GLOSSARY.md](../GLOSSARY.md).

## Goal

Learn what atproto makes possible by building a small del.icio.us-style app. It runs on localhost, and the same code can run at `strandline.link`. See [Localhost and hosted](#localhost-and-hosted). It has three features: save links, see links from people you follow on Bluesky, and see which links are popular.

Out of scope for v1: private saves, Spaces, Atmosphere Groups, article text extraction, offline reading and the iOS app. The design keeps room for private saves where noted. The iOS app has since been started, in `ios/`.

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
| `community.lexicon.bookmarks.bookmark` | Saves | Read, create, update, delete |
| `com.kipclip.annotation` | Saver's title, description, note | Read, create, update, delete |
| `network.cosmik.card` where `type` is `URL` | Saves from Semble | Read |
| `app.bsky.feed.post` | Shares | Read |
| `app.bsky.graph.follow` | Follow graph of signed-in accounts | Read |

Install the schemas from their publishers with `@atproto/lex`, and commit the result:

    npx lex install community.lexicon.bookmarks.bookmark com.kipclip.annotation network.cosmik.card

### Community bookmark

The key is a TID. `subject` (URI) and `createdAt` are required, `tags` is optional, and there is no title. Strandline writes exactly these fields. Other apps have added extra fields such as `title` and `$enriched`; Strandline ignores them.

### Annotation, and how it joins to a bookmark

An annotation is a separate record in the same account's repo. Its required `subject` is the AT URI of the bookmark, and it has optional `title`, `description`, `note`, `favicon` and `image`.

    at://did:plc:abc/community.lexicon.bookmarks.bookmark/3kxyz   subject: https://example.com/post
    at://did:plc:abc/com.kipclip.annotation/3kxyz                 subject: at://did:plc:abc/community.lexicon.bookmarks.bookmark/3kxyz
                                                                  title:   "My title"

Rules:

- **Write with the bookmark's record key.** kipclip looks annotations up by key, not by `subject`. In the live data 98% of annotations share their bookmark's key.
- **Read by `subject`.** If several annotations name one bookmark, prefer the one with the matching key, then the newest.
- **Ignore an annotation whose repo differs from its subject's repo.** Otherwise anyone could retitle someone else's save.
- Write one only when the user types a title, description or note, or when the page's title can't be read and their browser sent it; see [Titles](#titles). When both records are new, create them in one `applyWrites` call.
- When editing, change only the fields the user edited and keep the rest, since kipclip may have written them.
- When deleting a save, delete its annotation too, if one exists. Delete any under other keys as well.
- Before editing or deleting, read the records from the repo, since the index can be a moment behind another app. An edit fails if the annotation changed after it was read.
- If the only annotation is under another key, an edit copies it to the bookmark's key.
- kipclip also stores fetched page titles here, so an annotation title is not proof that a person typed it.

### Semble card

Read `content.url`, falling back to `url` if that is not a web link. Semble's own page metadata is ignored, since page titles come from the page. `createdAt` is optional here; see Timestamps under Sync.

A card whose `type` is `NOTE` is a comment on another card, named in `parentCard`, with its words in `content.text`. As with annotations, ignore a note whose repo differs from its card's, and use the newest if there are several. Skip cards of any other type.

### Links in a post

Read links from two places: the external embed card (including one nested beside a quoted post) and link facets in the text. Then:

- Each distinct normalized URL in the post is one share. A card and a facet for the same URL count once.
- Skip replies, reposts, links inside a quoted post, and links to `bsky.app` or the GIF hosts Bluesky embeds (Tenor, Giphy and Klipy).
- A post update replaces all of that post's shares. A post delete removes them all.
- Keep the post's text with each share, minus any link it spells out, since the feed shows the link already. A link behind words, such as "this essay", keeps them.

## Data model

Two SQLite files. `index.db` can be deleted and rebuilt at any time. `auth.db` cannot.

**index.db**

| Table | Columns |
|---|---|
| `account` | `did` PK, `handle`, `pds_url`, `status` |
| `link` | `id` PK, `normalized_url` unique, `page_title`, `page_description`, `fetch_status`, `fetched_at`, `is_hidden` |
| `hidden` | `kind` and `value` as a joint PK. A copy of the list in `auth.db` |
| `save` | `record_uri` PK, `did`, `link_id`, `source`, `original_url`, `tags` (JSON), `created_at`, `indexed_at`, `space_uri` |
| `annotation` | `record_uri` PK, `did`, `subject_uri`, `title`, `description`, `note`, `created_at` |
| `note` | `record_uri` PK, `did`, `subject_uri`, `text`, `created_at`. Semble's notes |
| `share` | `record_uri` and `link_id` as a joint PK, `did`, `original_url`, `created_at`, `indexed_at`, `text` |
| `follow` | `record_uri` PK, `follower_did`, `subject_did` |
| `circle_read` | `did` and `collection` as a joint PK: whose follows and posts have been read |
| `sync_cursor` | `stream` PK, `seq`, `updated_at` |
| `backfill_failure` | `did` and `collection` as a joint PK, `error`, `failed_at`, `attempts`, `retry_at` |

**Changing a layout.** Each file's layout is a list of SQL steps in code, and its `user_version` records the last one applied. A new file runs the whole list and an old one runs the rest, before anything is served. They run in one transaction, so a failure leaves the file as it was.

- Add a step for any change that SQL alone can make. This keeps page titles, and saves from repos that can't be read today.
- If a change to `index.db` needs records read again, the step marks what to read. For the save collections, add the repos to `backfill_failure` with an empty `retry_at`, so they are due at once. For posts and follows, delete their `circle_read` rows. The next start then reads them with the site up. Old rows show until their repo is read, and a restart carries on where it stopped.
- To shorten a list that has grown long, fold the steps into one with a higher `first` version. Older files are then rebuilt on the next start.
- Steps only go forward. A file newer than the code, as after switching branches, is refused and left alone.
- `auth.db` can only ever be migrated. It is copied first, with the same permissions, to `auth.db.before-upgrade.db`. The next start that has nothing to upgrade deletes the copy, since it holds live tokens.

**auth.db**: OAuth state, OAuth sessions keyed by DID, browser sessions, which include the iOS app's, sign-ins that app has still to collect (`app_sign_in`), who has joined or is waiting (`member`, and `admission` for whether new accounts are paused), what is hidden (`hidden`), and how much Strandline is used (`daily_total`). Browser tokens are stored hashed. Only one server may open it, because an OAuth refresh token works once. `npm run members` and `npm run hide` open it beside the server, but never touch those tokens. A lock on an empty file beside each database, `auth.db.lock` and `index.db.lock`, enforces this. The system lets go of it even after a crash.

Notes:

- `share` needs the joint key because one post can hold several links. Every other record table is keyed on record URI alone.
- `annotation` and `note` have no foreign key to `save`, because either can arrive first.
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
2. For each signed-in account, read its newest 5,000 follows, then each followed account's posts from the last 30 days.

Step 2 runs whenever someone joins the circle, not just in a rebuild: at sign-in, and on a new follow. `circle_read` records who has been read, so a restart carries on where it stopped. A rebuild reads the circle again too. On 2026-12-26, 740 followed accounts took about 40 seconds. Follows of deleted accounts are common, and show up as failures saying the repo could not be found.

**Finding an account's PDS and handle.** Fetch the DID document: `https://plc.directory/<did>` for `did:plc`, or `https://<host>/.well-known/did.json` for `did:web`. The PDS is the service whose id ends in `#atproto_pds`, and the handle is the `at://` entry in `alsoKnownAs`. A handle is only a claim until it resolves back to the same DID, so show the DID when it doesn't. Identity events on the stream trigger a refresh.

**Failed repos.** About 5% failed when measured. Try each repo up to three times with increasing delays, then store it in `backfill_failure` and carry on. Do not repeat a request the host rejected with a 4xx. When a host answers 429, wait as long as its `Retry-After` asks: up to 5 minutes in a rebuild, but only 10 seconds elsewhere, because waiting holds up the stream. An account its PDS reports as inactive is not a failure; store its status instead. If the PDS can't say, ask the relay with `com.atproto.sync.getRepoStatus`: "Could not find repo" can mean the account was deleted or that it moved. Believe the relay only when it says deleted, deactivated, suspended or taken down, since its other statuses are about its own trouble keeping up. Ask it one question at a time, and leave it alone for a minute if it doesn't answer: after 31 lookups at once, both of Bluesky's relays stopped accepting connections from here, though their status page showed no trouble. A permanently deleted identity isn't a failure either, though the relay goes on listing it. Drop deleted accounts, as for a delete event.

Retry a stored failure after an hour, doubling with each failure in a row up to a week, and never give up. This happens while the server runs, and a restart doesn't bring it forward. The stream stops for a retry and then resumes from its cursor, so an old listing never overwrites a newer event. Clear a failure on success. Backfill, rebuild and the CLI report all print how many are outstanding, so a rebuild never loses saves silently.

**Limits on reading.** Anyone can run a PDS, so none may hold up the rest. A repo gets 2 minutes, plus one wait its host asks for, and 30 MB for each collection. Going over is a failure like any other. On 2026-12-29 the largest repos took 24 seconds and 9 MB. A round of reading also stops starting on repos after a while: 15 minutes in a rebuild or for the circle, and 5 for retries. What it didn't reach is read later, so the site comes up without it.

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
- Signed-out visitors can set off 100 fetches every 10 minutes between them, apart from those for Popular. After that they see the URL. On 2026-12-30, hours after launch, a crawler opened every domain page and set off 10,000 in an hour. That used up the machine's CPU, and had us crawling other sites on its behalf. `robots.txt` also asks crawlers to leave out domain and account pages, and the API gives all bots that name themselves 30 requests a minute between them, since this one had 25 addresses and stayed under every other limit. Past that they get a 429 with `Retry-After`. Pages still load for them, as link previews need those.
- Use only pages that answer 200, since error and bot-check pages have titles of their own. Leave a failed page alone for a day.
- Some sites turn the server away and not a browser, such as techdirt.com on 2027-01-01, which answered with a bot check. We don't pose as a browser to get past one. Instead the iOS share sheet sends the title that the browser gave it. If the save has no title of its own, and the page's can't be read within two seconds, it becomes the saver's title. It is in the saver's own record, so a rebuild keeps it and other apps can show it. Like any saver's title, it is never shown on Popular.

## Comments

What people say about a link comes from three places: the `note` on a kipclip annotation, a Semble note, and the text of a Bluesky post that shares it. All three appear as a comment under the name of the person who wrote it.

- **Show comments only from the viewer and accounts they follow**, on every page. Otherwise anyone could put words on a popular link by saving it. Signed-out viewers see none.
- A post's text leaves out a link that stands alone, on its own line or after a finished sentence, because the feed shows the link already. A link inside a sentence stays, or the sentence would have a hole in it.
- Strandline writes comments to the annotation's `note`, which kipclip defines as the user's own.
- **Never show an annotation's `description` as a comment.** Apps often copy the page's description there. On 2026-12-29, 61 of the 96 we could compare were the same as the page's.
- Leave out a comment that only repeats the page title, and the text automations write on every save. That was at least 329 of 527 kipclip notes on the same day.

Most links have no comments. Of 60 accounts that had lately used Semble, 37 had written a note.

## Popular

For each link, take each account's most recent save in the last 7 days. Each account contributes `0.5 ^ (age in hours / 48)`. Sum these, require at least two accounts, and sort descending. An account that saved a link through both sources counts once. Window, half-life and minimum are constants in one file. Show the top 50, and link each to the original URL from its most recent save.

Signed-out visitors all see the same Popular, so the server works it out once and keeps it for 3 minutes. A save made or removed meanwhile shows up after that. Hiding something takes effect as soon as the index has it. An answer still waiting for titles isn't kept, or they would seem stuck. Signed-in people always get a fresh one, as it marks their own saves and shows comments.

When someone signed out opens Popular, its page has the list inside, so the browser doesn't have to ask for it. The page waits at most 0.2 seconds for profile pictures and not at all for titles. If any title is on its way, the page goes out without the list and the browser asks as usual. A page the browser brings up again with Back also asks, since that copy may be old, or from before signing in.

Each link has a column per day in the viewer's time zone, with one block per save, so you can see why it ranks where it does. Seven days back from now begins partway through a day, so there are eight columns, ending with today. A day shows at most 12 blocks, then a count, and people the viewer doesn't follow are left out first. More savers also means a bigger title.

Colour says who saved: yellow for the viewer, green for people they follow, violet for anyone else, which is every block when signed out. Blocks get paler with age, as those saves count for less. A row names only people the viewer follows. Selecting a link shows its description, everyone who saved it and when, and [comments](#comments). That is a panel beside the list on a wide screen, and opens in place on a narrow one.

The panel repeats the blocks above the list of savers. Pointing at a block picks out that saver in the list, and pointing at a saver picks out their block. In the list each saver has their Bluesky profile picture, or a letter without one. The server asks Bluesky's public API for the picture URLs, keeps them in memory, and waits at most a second. The browser loads the pictures from Bluesky's CDN, the only other host the page may load images from. Pictures Bluesky labels as adult or hidden are left out.

The page follows the system's light or dark setting unless the viewer picks one from the header, which that browser remembers.

**Save** writes a bookmark with just the URL, in one press. The list keeps its order until the page is reloaded, so nothing moves under the pointer. The button then says "Saved" and opens an editor for the note and tags, with a way to remove the save. The editor is beside the button on a wide screen and a sheet on a phone. It opens only when asked for, so saving stays quick. Typing a tag narrows the viewer's own tags to those that match and offers to add a new one, which steers people to tags they already have. A name that differs only in case picks the existing tag. Text left in the box when the editor closes is ignored, as it may only have been a search. Up to eight tags show at once, each with how many of the viewer's saves have it. Tags the viewer has used on the same domain come first, then their most used.

Tags other people use aren't suggested, because too few agree. On 2026-12-29, two or more accounts had put the same tag on only 5 of 168 popular links. By domain it was better, at 682 of 4,092 links saved that week, but mostly with broad tags such as `atproto` for github.com. If that changes, suggest only tags that several accounts agree on, as anyone can tag a link with anything.

Removing asks first if the save has a note, title or tags, and names them, since saving the link again wouldn't bring them back. The question takes the place of the editor's buttons, at the same size so that nothing moves, and the rest fades. Its own buttons are away from where "Remove save" was, so a double press removes nothing. Escape goes back to editing. Pressing outside the editor closes it unless something was changed. If the viewer saved the link more than once, it opens the latest community save and says how many there are. A link saved only on Semble shows its note and leads to Semble.

## The viewer's saves

Newest first, from both sources. An account can save the same link again, and each save stands alone: the page may have changed, and a fresh save returns it to the top. Popular still counts the account once, at its latest save. The grouping of URLs is too rough a guess to refuse a write over.

Strandline only reads Semble cards, since they also belong to Semble collections. Each one links to its page on Semble, where it can be managed.

One box both searches and saves. Words narrow the list to saves that contain all of them, in the title, address, note, description or tags. A web address shows whether the viewer already saved it, and offers to save it either way. An address without `https://` counts only if it has a path or starts with `www.`, since something like "node.js" is more likely a search.

The viewer's tags are beside the list, or above it on a phone, with a block for each save. Picking one narrows the list and puts the tag in the page's address, so Back and bookmarks work. Saves are grouped into today, the past week, and then months. A save shows five tags and a count of the rest, which opens them. The editor shows them all.

Edit opens the same editor as [Popular](#popular), for that save and not the latest of its link. Here it can also change the title, and the description if there is one.

In the iOS app a save has no buttons for this, to leave room for more saves. Swiping it left shows Edit and Remove, and swiping all the way is the same as pressing Remove. Holding it opens a menu with both, which also works with a pointer, and VoiceOver has them as actions. None of these is there for a save that Strandline can't change.

Removing from the list always asks first, since a long swipe is easy to make by accident. The question names the save, and the note, title, description and tags that go with it, from the list as it was last loaded. Edit reads the save again first, because saving tags replaces them all. The list does one of these at a time. The save fades while it waits, and says so if it didn't work.

### Saving from the iOS share sheet

The share sheet has room for a note and tags before saving, so it asks for them in the same form. Nothing is sent until Save is pressed, and the form says that anyone can see a save. It sends the title the browser gave it as `browserTitle`, and shows it first. The server uses that only if it can't read the page's own (see [Titles](#titles)).

- **A link that is already saved** opens its latest community save for editing, as the button on Popular does, and there is no way to make a second save. Someone who wants one can use the box on Your saves. A link saved only on Semble can also be saved here.
- The check for that starts when the sheet opens, and Save waits for it. Typing doesn't: a save's tags join those already chosen, and its note is shown beside one already begun, which replaces it. If the check fails the form says so and offers to try again, because guessing could make a second save.
- **Nothing is retried without a press.** When an answer is lost, or the server says that it or the account's server failed, the save may have been made. The next press of Save looks for it first, and sends nothing if it is there.
- The extension doesn't sign anyone in. It uses the app's token from a shared keychain group, and sends people to the app if there is none. If the server says the sign-in has ended it forgets that token, unless the app has stored a newer one. The app looks at the token again whenever it comes to the front.
- It is offered only when an app shares one web link. iOS can't tell us that a text has a link somewhere in it, so offering it for text would mean offering it for every text.

## Friends feed

Saves and shares by accounts the viewer follows, newest first, grouped by link. Each entry names an account once and says whether it saved the link, posted it or both. "Posted" links to the Bluesky post. Repeat saves and shares collapse to the latest of each. The viewer's own saves and shares are left out. Like Popular, it shows the page title and never a saver's.

One busy account must not bury the rest, so each account gets its newest three links a day (in UTC), and the last of those carries a line such as "12 more from @name" that opens the others in place. A link from two or more followed accounts is always shown and doesn't count toward anyone's three. Folding by day still works when two busy accounts take turns, where collapsing runs of links would not. A cursor holds the time its first page was read, and later pages ignore anything newer, so new links can't move others in or out of a fold between pages. A domain's Friends list isn't folded.

Links are grouped under the day of their latest save or share, in the viewer's time zone. Notes and post text appear under each link, with the account's name when several accounts are involved. Links in a row from one account sit together under one name and face. Saving works as it does on Popular.

Beside the feed is a short list of links that at least two followed accounts saved this week. It is Popular, counting only those accounts, and is hidden when there are none.

While the followed accounts are still being read, the page shows what it has and how far along it is.

## Domains and accounts

Every link shows its title, which opens the page, and beside it its domain, which opens the domain's page. The domain stays visible everywhere, even on its own page, because it says where a link comes from. Every account name opens that account's page.

**A domain** has up to three lists, with a count for each: everyone's saves, saves and shares by accounts the viewer follows, and the viewer's own saves. It opens on the list the viewer came from, or if that is empty, the first that isn't. Most domains have only one saved link. Signed-out viewers see only the first list.

- "Everyone" leaves out shares, since we hold them only for accounts that signed-in people follow. So "Friends" can have links that "Everyone" does not.
- "You" is the same list as Your saves, narrowed to the domain, so saves can be edited there. A link saved twice counts twice.
- Saving from a list changes its button and the counts but not the list, as the link would jump to the top.
- A domain is an exact host without its `www.`, whatever the port. That suits `someone.substack.com` but mixes unrelated people on `github.com`.

**An account** has one list: its saves, plus its shares if the viewer follows it. The page can be opened by handle or DID. The ring around the account's picture has the colour that Popular gives its blocks. The viewer's own page shows what others see and leads to Your saves.

Both show page titles, never another account's saver's title.

## Auth and writes

The backend holds all OAuth tokens. The browser gets an HTTP-only session cookie and never sees them. Any atproto account can sign in, once there is room for it.

- `@atproto/oauth-client-node`. On localhost it uses the development client: `client_id` origin `http://localhost`, redirect to `127.0.0.1`, public client.
- On your own machine, open the app at `http://127.0.0.1`, not `localhost`. The callback lands on `127.0.0.1`, and a cookie set on one is not sent to the other.
- Scopes ([permission spec](https://atproto.com/specs/permission)): `atproto`, `repo:community.lexicon.bookmarks.bookmark` and `repo:com.kipclip.annotation`. Both grant create, update and delete. Updating a bookmark is only for its tags.
- For the localhost client the scopes are part of the client's ID, so changing them ends every sign-in at its next token refresh. A sign-in without a scope we need counts as signed out straight away, so people are asked once instead of meeting an error later.
- State-changing requests must have a matching `Origin` header. One with none at all is accepted only from the iOS app: with a token, or to start or collect a sign-in. Neither goes by a cookie, and a browser always names the origin.
- Starting a sign-in sets a short-lived cookie that the callback must match, so a link can't sign you in to someone else's account.
- Sign-ins last 14 days on localhost, the atproto spec's limit for public clients, and 90 hosted. A hosted client has no limit, but we read the follows of everyone signed in, so people who left shouldn't count for ever. If the account's server ends the session sooner, the browser is signed out too. Once a sign-in has run out in every browser, its tokens are deleted and its follows are no longer read.
- One address can make 600 API requests a minute, or 120 when signed out, and start 20 sign-ins in 10 minutes. After that the answer is 429 with `Retry-After`. The addresses in one IPv6 /64 count as one. Counts are kept in memory. Behind a proxy, `CLIENT_IP_HEADER` names the header with the visitor's address.

### Signing in from the iOS app

The app never sees OAuth tokens either. It gets a session token of Strandline's own, and sends it as `Authorization: Bearer`. The token is kept hashed beside the browsers' and lasts as long. A request that brings one goes by it alone, and ignores cookies.

1. The app makes a secret and sends its SHA-256, the challenge, with the handle to `POST /api/app/login`. It opens the address it gets back in the system's browser sheet.
2. The OAuth callback sees that an app started this sign-in, so it sets no cookie. It sends the browser to the app's return address with a code, or with the reason it didn't work.
3. The app trades the code and its secret for a token at `POST /api/app/session`. The code works once, for a minute, and a wrong secret spends it.

The browser can't be tied to the app with a cookie, since the app made the first request. The secret does that job. Someone who sends you a link from their own app gets nobody signed in: their code is no use to your app, and they never see it.

Hosted, the return address is `https://strandline.link/app/signed-in`. Only an app that the site names can catch it, which it does in `/.well-known/apple-app-site-association` from `IOS_APP_ID`. That publishes the Apple team ID, which isn't a secret. On localhost it is `strandline://signed-in`, which any app could claim, for trying the app against your own server.

### Signing in

As someone types their handle, up to four accounts are suggested, starting with the first character and without waiting for a pause. The server asks Bluesky's public API for them, so Bluesky sees what was typed but not who typed it. A handle Bluesky doesn't know can still be typed in full.

There is no separate sign-in page. Pressing "Sign in", or Save while signed out, opens the form over the page they're on. Signed out, Popular starts with a short pitch: what Friends and Your saves are for, and a button to sign in. Without it nothing on the page gave a reason to. The tabs show too, and Friends and Your saves have the form in place of their contents, with a line on what the page is for and the top of Popular beside it.

Signing in returns to the same page. Someone who pressed Save comes back with that link picked out, but it isn't saved for them, because a save is public and they should press the button themselves. A sign-in that fails returns to the same place and says so. The server keeps the page to return to in a short-lived cookie, and accepts only paths on Strandline itself, so a sign-in can't be used to send someone to another site.

**Write allowlist.** `WRITE_ALLOWLIST` lists the DIDs the server may write to, and defaults to empty. All writes go through one function that checks it. During development it holds only a test account. An account off the list can sign in and look, and the page says it can't save yet. `ANYONE_CAN_SAVE` lets every account that can sign in save, and is on at strandline.link since 2026-12-29. The server refuses to start with it unless its address is HTTPS, so a copy on someone's own machine can't turn it on by accident.

### Who gets in

Each new account means reading everyone it follows, so accounts are let in at a rate the server can keep up with. Nobody is chosen: it is first come, first served, with no invitations.

- The first 50 get in at once. After that the 10 who have waited longest get in each day (UTC), up to `MEMBERS_MAX`, 200 unless set.
- Someone joins the queue by signing in, which proves the account is theirs. Then their tokens are dropped, and only the DID and the time are kept. The page gives the day to come back, as we have no way to reach them.
- The limit applies at sign-in rather than at saving, because reading follows is the expensive part.
- A member stays one after signing out or running out. Accounts signed in when this was added are members.
- Whoever runs the server can list members, let one in early, remove one, or pause new ones. The list shows when people joined, never when they visit or what they do.
- With `NOTIFY_URL` set, one message a day gives the numbers and no names, on days when someone joined or is waiting.

### Privacy page

`/privacy` says what Strandline keeps, who else sees it, how to be hidden and how to get in touch. Every page and the sign-in form link to it, and so does the OAuth client metadata. Check it whenever a change stores or sends something new.

### Hiding

Two accounts are enough to put a link on Popular, and people may not want their public saves gathered here. Whoever runs the server can hide an account, a domain or a link with `npm run hide`.

- What is hidden is gone for everyone from Popular, the friends feed, and domain and account pages. A hidden account doesn't count toward Popular.
- An account still sees its own hidden saves on Your saves, and can edit them. Nothing changes in its repo, so other apps show them as before.
- Hiding a domain hides its subdomains, since whoever has one can make any number of them.
- The list is in `auth.db`, because it can't be read back from the network. The server copies it to the index before serving it, and again within a minute of a change. New links are checked as they arrive.

### Counting use

Totals only, and never who. The server adds one to the day's total for each page view, sign-in, new account, save, edit and removal, in `auth.db`, since a rebuild couldn't bring them back.

- Never count by account, address, tag or link, not even hashed, and never keep a time more exact than the day. A page view records the kind of page, not which domain or account.
- There are no unique visitors or referrers, since both need something that tells people apart.
- A page view is a browser asking for a page, which it says in `Sec-Fetch-Dest`. That leaves out most bots, and those that give their name are left out too. A crawler that drives a real browser and doesn't say so is still counted: on 2026-12-30 one opened about 120 domain pages in five minutes.
- A new account is one that signs in for the first time, even if it then has to wait.
- Fly's Prometheus reads `/metrics` every 15 seconds, on a port the public can't reach. Usage there changes once an hour. Live totals on a quiet site would show each visit as it happened, and so what one person did and when.
- Health there is live: how long since the saves stream moved, and how many accounts can't be read.
- Fly keeps about 15 days. `npm run usage` has every day since counting began, 2026-12-30.
- `docs/grafana-dashboard.json` shows it all in Fly's Grafana. It sends no alerts. UptimeRobot does that.

### Localhost and hosted

Settings from the environment decide which, all read in `server/settings.ts`. With none, the server is for this machine alone. An `https://` `PUBLIC_URL` makes it hosted.

| | Localhost | Hosted | iOS |
|---|---|---|---|
| Client | Virtual localhost client | Client metadata at `/oauth-client-metadata.json` | Uses the hosted backend |
| Authentication | Public client | Confidential client. The key is `OAUTH_PRIVATE_KEY`, and its public half is at `/oauth-jwks.json` | Same as hosted |
| Sign-in lasts | 14 days | 90 days | Same as hosted |
| Caller's credential | Cookie | Cookie, sent only over HTTPS | App session token, sent as a header |

Routes ask the auth module for the current DID and nothing else.

The metadata's address is the client's ID. Changing it, or the key, signs everyone out. A hosted server also sends every other host name to its own, and tells browsers to use only HTTPS.

## API

JSON only, all under `/api`. The web app has no other way in, so the iOS app uses the same routes.

| Route | Purpose |
|---|---|
| `GET /api/popular` | Popular links, saying which savers the viewer follows and which links they have saved. `?from=friends` counts only accounts the viewer follows, and needs a sign-in. 503 with `index_not_ready` during a rebuild |
| `GET /api/feed` | Friends feed, 50 links at a time |
| `GET /api/saves` | The viewer's saves, newest first, 50 at a time. `?domain=`, `?url=`, `?tag=` and `?q=`, a search, narrow them |
| `GET /api/tags` | The tags on the viewer's community saves with counts, the most used first. `?url=` puts those used on its domain ahead |
| `GET /api/domains/:domain` | The domain's lists, with counts, and which to open given `?list=` |
| `GET /api/domains/:domain/links` | One list, 50 links at a time: `?list=everyone` or `friends` |
| `GET /api/accounts/:account` | An account's links by handle or DID, 50 at a time |
| `POST /api/saves` | Save a link: URL, optional tags, title, description, note. `browserTitle` is used if there is no title and the page's can't be read |
| `PATCH /api/saves/:rkey` | Edit the saver's title, description, note or tags. Tags are replaced as a whole |
| `DELETE /api/saves/:rkey` | Delete a community save and its annotation |
| `GET /api/me`, `POST /api/login`, `GET /api/oauth/callback`, `POST /api/logout` | Session. `POST /api/login` takes an optional `returnTo` path |
| `POST /api/app/login`, `POST /api/app/session` | Start a sign-in from the iOS app, and collect its token |

After a successful write, update `index.db` immediately. The same event arriving on the stream is then a no-op.

`GET /api/health` is for monitoring. It answers 503 when the saves cursor is over 15 minutes old, which means the stream has stopped. Retrying failed repos can hold it up for several minutes. A rebuild counts as healthy, since it ends by itself. It doesn't notice a stopped friends feed.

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

## Hosting

One Fly.io machine with 1 GB of memory and a 3 GB volume, always on, in the region nearest the Jetstream instance. `fly.toml` and the `Dockerfile` describe it.

- **Never two machines.** Only one process may open the databases, so each deploy stops the server for a moment, and there is no spare.
- Fly checks that pages can be served, and stops sending visitors when they can't. It doesn't use `/api/health`, since old pages are better than none when the stream has stopped. An uptime check outside Fly asks that.
- Every push to `main` deploys once the checks pass, unless it only changes Markdown files, `docs/` or `ios/`.
- Fly takes a snapshot of the volume each day and keeps 14. Losing `auth.db` signs everyone out and forgets who joined, and `index.db` rebuilds itself.
