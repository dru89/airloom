# Airloom

Social link saving on [atproto](https://atproto.com). Save links to your own repo, see links from people you follow on Bluesky, and see what's popular across the network.

**Status: milestone 2 of 4.** Airloom collects saves from the network into SQLite and shows the week's popular links on a web page. There is no sign-in yet. The design is in [docs/spec.md](docs/spec.md) and the terms are in [GLOSSARY.md](GLOSSARY.md).

## Setup

You will need Node 24 or later.

    npm install
    npm start

Then open http://127.0.0.1:3000. The page shows a message until the index is ready.

The first start reads every save on the network into `index.db`, which takes a few minutes, then follows new ones until you press Ctrl-C. Later starts resume where the last one stopped, or rebuild if that was more than 36 hours ago. This only reads public data and needs no account.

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

Before milestone 3 you also need an atproto account for testing. Saving a link writes a real, public record, even when Airloom runs on localhost, so the server only writes to accounts listed in `WRITE_ALLOWLIST`. That list starts empty.
