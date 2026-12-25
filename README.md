# Airloom

Social link saving on [atproto](https://atproto.com). Save links to your own repo, see links from people you follow on Bluesky, and see what's popular across the network.

**Status: planning.** There is no code yet. The design is in [docs/spec.md](docs/spec.md) and the terms are in [GLOSSARY.md](GLOSSARY.md).

## Setup

You will need Node 24 or later. Install and run steps arrive with milestone 1.

Before milestone 3 you also need an atproto account for testing. Saving a link writes a real, public record, even when Airloom runs on localhost, so the server only writes to accounts listed in `WRITE_ALLOWLIST`. That list starts empty.
