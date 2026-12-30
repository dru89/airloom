const CONTACT = 'support@unremarkable.dev'
const contact = <a className="text" href={`mailto:${CONTACT}`}>{CONTACT}</a>

/** What Strandline keeps, who sees it, and how to be left out. Keep it true when either changes. */
export function PrivacyPage() {
  return (
    <main className="prose">
      <h1>Privacy and contact</h1>
      <p className="lead-in">Strandline collects links that people save in public and shows them together. One person runs it as a personal project, without ads. Write to {contact} with any question or request.</p>

      <h2>Saves are public</h2>
      <p>Each save is a public record in the saver’s own account, along with its title, note, and tags. Anyone can read these records in Strandline or in any other app, without signing in.</p>
      <p>Strandline also shows saves that people make in other apps, including kipclip and Semble. Your saves may appear here even if you have never used Strandline. When you delete a save in any app, Strandline deletes its copy.</p>

      <h2>Hiding links</h2>
      <p>To hide your links, write to {contact} with your handle. After that, nobody else can see your saves, or links you posted, on Strandline. Hiding doesn’t change your own account, and other apps still show your saves.</p>
      <p>You can also report a link or a site. Strandline may hide it from everyone. Strandline can’t delete other people’s saves, because those records are in their own accounts.</p>

      <h2>If you sign in</h2>
      <p>You enter your password on your account’s own server. Strandline never receives it. Strandline stores:</p>
      <ul>
        <li>Access tokens that let it add, change, and delete your saves and their notes. They don’t allow any other change to your account. Strandline deletes them when you sign out of every browser, or 90 days after your last sign-in.</li>
        <li>The list of accounts you follow on Bluesky, and the links those accounts posted in the last 30 days. Your Friends page uses both. Strandline deletes them when no signed-in person needs them.</li>
        <li>Your account’s ID, the time you first signed in, and the time you joined. Strandline keeps these after you sign out. Write to {contact} to have them deleted.</li>
      </ul>
      <p>Strandline makes a backup each day and deletes it after 14 days. Anything deleted from Strandline stays in those backups until then.</p>

      <h2>What Strandline doesn’t store</h2>
      <p>Strandline doesn’t record which pages you view or which links you open. It counts page views, sign-ins, new accounts, saves, edits, and removals, and keeps one total of each per day. The totals include the kind of page, such as Popular or a domain’s page. They don’t include who did something, or which domain, account, or link it was about.</p>
      <p>Strandline sets cookies only to sign you in. Your browser remembers your light or dark setting. Strandline holds your IP address in memory for up to 10 minutes, to limit how many requests one visitor can make.</p>

      <h2>Other companies</h2>
      <ul>
        <li>Your browser loads profile pictures from Bluesky, so Bluesky receives your IP address.</li>
        <li>Strandline sends what you type in the sign-in form to Bluesky to find matching accounts. It doesn’t tell Bluesky who you are.</li>
        <li>Fly.io hosts the server in the United States.</li>
      </ul>
    </main>
  )
}
