# Strandline

A hack project for learning atproto: save links, see links from people you follow, see popular links. Prefer simple and readable over scalable.

Read [docs/spec.md](docs/spec.md) before changing sync, records, auth, ranking or the data model. It holds the decisions and the reasons. Use the terms in [GLOSSARY.md](GLOSSARY.md) in code, UI and docs, especially **save** versus **share**. If a decision changes, update the spec in the same change.

## Guardrails

- **Writes to atproto are real and public, even from localhost.** Use the test account. Ask Drew before running anything that writes to Drew's own repo, every time, and leave adding that account to `WRITE_ALLOWLIST` to Drew.
- `auth.db` holds the only data that cannot be rebuilt. Everything in `index.db` must be recoverable with `npm run rebuild`; if a feature would break that, raise it first.
- Requests to any host learned from the network, including PDS hosts, go through the guarded fetch.
- Business logic lives behind the JSON API, because an iOS app will use the same one.

## atproto

The APIs changed a lot in 2026, so check current docs before using one: https://atproto.com, and https://bsky.network/docs for Jetstream. Use `@atproto/lex` where older examples use `@atproto/api`.

Easy to get wrong:

- An annotation must reuse its bookmark's record key, or kipclip won't find it.
- Jetstream v2 cursors are sequence numbers that expire after 36 hours on the hosted instances. They are not interchangeable with v1 cursors.
- Jetstream's collection filter does not filter account and identity events. Expect them for accounts we don't know.
- Open the app at `127.0.0.1`. On `localhost` the sign-in cookie is lost.

## Working rhythm

Work one milestone at a time, tracked as GitHub issues. After each, stop and show Drew how to verify it.
