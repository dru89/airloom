# Strandline

Social link saving on [atproto](https://atproto.com). Save links to your own repo, see links from people you follow on Bluesky, and see what's popular across the network.

A strandline is the shifting band of things left along a shore at high water. The app's domain is `strandline.link`.

**Status: all four v1 milestones are built.** Strandline collects saves from the network, shows the week's popular links, lets you sign in to save, edit and delete your own, and shows links saved or shared by the accounts you follow. Selecting a domain or an account shows the links from it. The design is in [docs/spec.md](docs/spec.md) and the terms are in [GLOSSARY.md](GLOSSARY.md).

## Setup

You will need Node 24 or later.

    npm install
    npm start

Then open http://127.0.0.1:3000. The page shows a message until the index is ready.

The first start reads every save on the network into `index.db`, which takes a few minutes, then follows new ones until you press Ctrl-C. Later starts resume where the last one stopped, or rebuild if that was more than 36 hours ago. If the database layout has changed, the files are upgraded in place. This only reads public data and needs no account.

In another terminal:

| Command | What it does |
|---|---|
| `npm run dev` | Serves the page with live reload while you edit `web/`. Needs `npm start` running too |
| `npm run cli recent` | Lists the newest saves |
| `npm run cli stats` | Reports data volume, stream position and failed repos |
| `npm run cli failures` | Lists repos that could not be read, and why |
| `npm run cli compare a.db b.db` | Shows how two indexes differ |
| `npm run rebuild` | Deletes `index.db` and reads everything again. Stop `npm start` first |
| `npm run lint`, `npm run typecheck` and `npm test` | Check the code. CI runs all three on every pull request |

Set `INDEX_DB` to use another file, or `PORT` for another port. After changing the schemas in `lexicons/`, run `npm run lexicons` to regenerate `shared/lexicons/`.

## Saving links

Saving a link writes a real, public record, even when Strandline runs on localhost, so use an atproto account made for testing. A second Bluesky account works. The server writes only to accounts you list:

    cp .env.example .env

Put the test account's DID in `WRITE_ALLOWLIST` and restart. Then open http://127.0.0.1:3000 and sign in. Use `127.0.0.1`, not `localhost`, or the sign-in is lost.

The Friends page needs only a sign-in, not a place on that list. The first visit reads the last 30 days of posts from everyone you follow, which takes a minute or so for several hundred accounts.

`auth.db` holds your sign-ins, including tokens that can write to your account. Keep it private. If you delete it, sign in again.

## Settings for a public server

On your own machine you need none of these.

| Setting | What it does |
|---|---|
| `PUBLIC_URL` | Where people open the app, such as `https://strandline.link` |
| `OAUTH_PRIVATE_KEY` | Proves to account servers that this is Strandline. Make one with `npm run oauth-key` and keep it secret. Changing it signs everyone out |
| `LISTEN_HOST` | The network address to listen on. `0.0.0.0` in a container |
| `CLIENT_IP_HEADER` | The header where your proxy puts the visitor's address, for the rate limit. Set it only behind a proxy that always overwrites it |
| `ANYONE_CAN_SAVE` | `true` lets every account save, not only those in `WRITE_ALLOWLIST` |
| `IOS_APP_ID` | The iOS app that may sign people in here, as its Apple team ID and bundle ID. Anyone can read it on the site |
| `METRICS_PORT` | Publishes usage and health for Prometheus at `/metrics` on this port. The public must not be able to reach it |
| `MEMBERS_MAX` | How many accounts may join in all. 200 unless set |
| `NOTIFY_URL` | An [ntfy](https://ntfy.sh) topic, such as `https://ntfy.sh/<something unguessable>`, to tell once a day how many joined and are waiting. Anyone who knows the address can read it |

`GET /api/health` answers 503 when Strandline has stopped receiving saves.

## Who can sign in

The first 50 accounts get in at once. After that people join a queue, and the 10 who have waited longest get in each day. `npm run members` lists who has joined or is waiting, and when. It works while the server runs:

| Command | What it does |
|---|---|
| `npm run members let-in <handle>` | Lets someone in now, or before they ask |
| `npm run members remove <handle>` | Signs someone out and keeps them out |
| `npm run members forget <handle>` | Signs someone out and deletes what is kept about them, when they ask |
| `npm run members pause` | Makes everyone new wait. `resume` undoes it |

## Hiding things

Hidden things disappear for everyone from Popular, Friends, and the pages for domains and accounts. The server notices within a minute. Nothing changes in anyone's account, and people still see their own saves.

| Command | What it does |
|---|---|
| `npm run hide account <handle> [why]` | Hides everything an account saves or posts |
| `npm run hide domain <domain> [why]` | Hides every link to a domain and its subdomains |
| `npm run hide link <url> [why]` | Hides one link |
| `npm run hide` | Lists what is hidden, and why |
| `npm run unhide account <handle>` | Shows it again. Works for a domain or link too |

On the server, it is `fly ssh console -C "node server/hide-cli.ts hide ..."`, or `unhide`.

## Usage

`npm run usage` prints page views, sign-ins, new accounts, saves, edits and removals for the last 30 days. `npm run usage 90` goes back further. These are totals, and nothing records who did what.

The live site also has a dashboard in Fly's Grafana. To add it, open https://fly-metrics.net, choose Dashboards, New, then Import, upload `docs/grafana-dashboard.json`, and pick the Prometheus data source. Usage there changes once an hour. Import the file again after changing it.

## The iOS app

`ios/` has an app for iPhone and iPad, with iOS 26 or later. It shows popular links and, once you sign in, your saves, which you can search, narrow by tag or domain, edit and remove. It also adds Strandline to the share sheet, to save a link from Safari or another app. Open `ios/Strandline.xcodeproj` in Xcode 27 or later, or run its tests:

    xcodebuild test -project ios/Strandline.xcodeproj -scheme Strandline -destination 'platform=iOS Simulator,name=iPhone 17'

The layout goes by the size of the window, not by the device, since an iPad's windows can be resized. Check changes to it in a narrow window as well as a wide one, and run the tests on an iPad too. The app keeps to one window, because its search and its open editor belong to the whole app.

The app uses the live site, so a save edited or removed in it is really changed in your account, where anyone can see it. Use the test account. To see a debug build with made-up data instead, set `STRANDLINE_STUB` to one of the scenarios in `ios/Shared/StubServer.swift`.

The share extension uses the live site only in release builds. In a debug build it always has made-up data, and saves nothing. To see a scenario, put it in the address before sharing the page, as in `https://example.com/?stub=signed-out`. `https://example.com/tides` is saved already, and a note that says "fail" or "lost" makes saving go wrong.

`ios/Strandline` is the app, `ios/Share` is the extension, and both compile `ios/Shared`. The version and build number are set once, on the project, since the two must match. CI doesn't build the app, so run its tests before merging a change to it.

## Deploying

[docs/runbook.md](docs/runbook.md) has the commands for running the live site: requests from people, spam and outages.

Strandline runs on [Fly.io](https://fly.io), as `fly.toml` describes. Pushing to `main` deploys it once the checks pass, unless only Markdown files, `docs/` or `ios/` changed. To set it up from nothing, with [flyctl](https://fly.io/docs/flyctl/install/) installed:

    fly auth login
    fly apps create strandline
    fly secrets set OAUTH_PRIVATE_KEY="$(npm run --silent oauth-key)" WRITE_ALLOWLIST=<DID>
    fly deploy --ha=false
    fly certs add strandline.link
    fly certs add www.strandline.link

`--ha=false` keeps it to one machine. The last two print the DNS records to add. Then let GitHub deploy:

    fly tokens create deploy --expiry 8760h | gh secret set FLY_API_TOKEN

| Command | What it does |
|---|---|
| `fly logs` | Shows what the server prints |
| `fly ssh console -C "node server/cli.ts stats"` | Runs a CLI command there |
| `fly ssh console -C "node server/members-cli.ts"` | Lists who has joined or is waiting. Takes the same words as `npm run members` |
| `fly volumes snapshots list <volume>` | Lists the daily snapshots. `fly volumes list` gives the volume |
| `fly volumes create data --snapshot-id <id> --region iad --size 3` | Makes a new volume from one |
