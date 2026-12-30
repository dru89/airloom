# Strandline

Social link saving on [atproto](https://atproto.com). Save links to your own repo, see links from people you follow on Bluesky, and see what's popular across the network.

A strandline is the shifting band of things left along a shore at high water. The app's domain is `strandline.link`, though for now it only runs on your own machine.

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
