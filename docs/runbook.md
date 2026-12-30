# Runbook

What to run at strandline.link when someone asks for something, or when something breaks. The commands need [flyctl](https://fly.io/docs/flyctl/install/), signed in with `fly auth login`. They work from any folder and while the server runs.

Reasons are plain words with no quotes or apostrophes. Don't put anyone's email address in one.

## Requests from people

### "Hide my links"

1. Check that the account is theirs. Anyone can write an email that names someone else's handle. Ask them to post or message from that account on Bluesky.
2. Hide it:

       fly ssh console -a strandline -C "node server/hide-cli.ts hide account someone.bsky.social they asked"

3. Look at the count it prints, and at `https://strandline.link/account/someone.bsky.social` a minute later. It should say there is nothing from that account.
4. Reply that other apps still show their saves, and that deleting a save in any app removes it from Strandline too.

To undo it:

    fly ssh console -a strandline -C "node server/hide-cli.ts unhide account someone.bsky.social"

### "Delete what you have about me"

Check that the account is theirs, as above. This signs them out and deletes the record of when they joined:

    fly ssh console -a strandline -C "node server/members-cli.ts forget someone.bsky.social"

Their public saves still show, so ask whether they want those hidden as well. Backups keep the old record for 14 days. They can sign in again later as a new person.

### "This link or site shouldn't be here"

Look at it first, and decide. For one link:

    fly ssh console -a strandline -C "node server/hide-cli.ts hide link https://example.com/page reported"

For a whole site and its subdomains:

    fly ssh console -a strandline -C "node server/hide-cli.ts hide domain example.com spam"

Check the count. A big number may mean you hid a site that many people use. It also covers anyone who saves the link later.

### "Can I get in sooner?"

Works before or after they first sign in:

    fly ssh console -a strandline -C "node server/members-cli.ts let-in someone.bsky.social"

## Spam and abuse

Hide the account, as above. That is enough for most spam, since the account may never have signed in here. If it has, this also signs it out and stops it signing in again:

    fly ssh console -a strandline -C "node server/members-cli.ts remove someone.bsky.social"

`let-in` undoes that. If many accounts arrive at once, make everyone new wait while you look:

    fly ssh console -a strandline -C "node server/members-cli.ts pause"
    fly ssh console -a strandline -C "node server/members-cli.ts resume"

To stop everyone saving, remove `ANYONE_CAN_SAVE` from `fly.toml` and merge that. Only accounts in the `WRITE_ALLOWLIST` secret can save after it deploys. Saves already made stay.

## Looking around

| Question | Command |
|---|---|
| Who has joined or is waiting? | `fly ssh console -a strandline -C "node server/members-cli.ts"` |
| What is hidden, and why? | `fly ssh console -a strandline -C "node server/hide-cli.ts hide"` |
| How much is it used? | `fly ssh console -a strandline -C "node server/usage-cli.ts"`, or the Strandline dashboard at https://fly-metrics.net |
| How much is stored? | `fly ssh console -a strandline -C "node server/cli.ts stats"` |
| Which accounts can't be read? | `fly ssh console -a strandline -C "node server/cli.ts failures"` |
| Is it healthy? | `curl https://strandline.link/api/health` |
| What is it printing? | `fly logs -a strandline` |

A few unreadable accounts are normal. They are tried again on their own.

## When UptimeRobot says it is down

It checks every five minutes, and a deploy can set it off if the two coincide. Wait for the next check if one just ran.

1. Look at `https://strandline.link/api/health`. If it answers `stream_stopped`, pages still work but new saves aren't arriving.
2. Run `fly status -a strandline` and `fly logs -a strandline`.
3. If the machine is stopped, start it. `fly status` gives its ID:

       fly machine start <id> -a strandline

4. If it is running but stuck, restart it. It catches up on what it missed for up to 36 hours, and after that it rebuilds, which takes a few minutes:

       fly machine restart <id> -a strandline

5. If it began with a deploy, revert that pull request on GitHub and merge the revert. This doesn't work if the deploy changed a database's layout, because older code refuses the newer file. Fix the problem in a new change instead.

## Losing data

Only `auth.db` matters. It holds sign-ins, who has joined, what is hidden, and the usage totals. `index.db` rebuilds itself.

Fly takes a snapshot each day and keeps 14. To take one before something risky:

    fly volumes list -a strandline
    fly volumes snapshots create <volume> -a strandline
    fly volumes snapshots list <volume> -a strandline

To make a new volume from one:

    fly volumes create data --snapshot-id <snapshot> --region iad --size 3 -a strandline

On 2026-12-29 a snapshot was restored to a separate machine, and both databases were intact. Moving the live server onto a restored volume hasn't been tried, so don't delete the old volume until the new one works.

## Once a year

GitHub's permission to deploy expires on **2027-12-30**. Deploys fail after that. From this repo's folder:

    fly tokens create deploy --expiry 8760h -a strandline | gh secret set FLY_API_TOKEN
