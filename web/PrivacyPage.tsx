const CONTACT = 'support@unremarkable.dev'
const contact = <a className="text" href={`mailto:${CONTACT}`}>{CONTACT}</a>

/** What Strandline keeps, who sees it, and how to be left out. Keep it true when either changes. */
export function PrivacyPage() {
  return (
    <main className="prose">
      <h1>Privacy and contact</h1>
      <p className="lead-in">Strandline gathers links that people have saved in public, and shows them in one place. It is a small personal project, with no ads. To reach the person who runs it, write to {contact}.</p>

      <h2>Saves are public</h2>
      <p>A save, with its title, note, and tags, is a public record in the saver’s own account. Anyone can read it, here or in any other app, signed in or not.</p>
      <p>That includes saves made with other apps, such as kipclip and Semble, so you can appear here without ever having used Strandline. If you delete a save, in any app, it goes from here too.</p>

      <h2>Being hidden</h2>
      <p>If you don’t want your links on Strandline, write to {contact} with your handle. Nobody else will see them here after that. They stay in your own account, and other apps will show them as before.</p>
      <p>You can also write about a link or a site that shouldn’t be here.</p>

      <h2>If you sign in</h2>
      <p>You enter your password on your account’s own server, and Strandline never sees it. Strandline keeps:</p>
      <ul>
        <li>Permission to add, change, and delete your saves and their notes, and nothing else. It is given up when you sign out everywhere, or 90 days after you last signed in.</li>
        <li>Who you follow on Bluesky, and the links they posted in the last 30 days, for your Friends page. These go once nobody signed in needs them.</li>
        <li>Your account’s ID, when you first signed in, and when you got a place. These stay after you sign out. Write to {contact} to have them deleted.</li>
      </ul>
      <p>Backups are made each day and deleted after 14 days.</p>

      <h2>What isn’t kept</h2>
      <p>Strandline doesn’t record which pages you look at or which links you open. Its only cookies are for signing in. Your network address is held in memory for up to 10 minutes, to stop anyone overloading the server.</p>

      <h2>Who else is involved</h2>
      <ul>
        <li>Profile pictures come straight from Bluesky, which can see your network address when they load.</li>
        <li>What you type in the sign-in form is sent to Bluesky to find matching accounts, without saying who typed it.</li>
        <li>The server is in the United States, and is run by Fly.io.</li>
      </ul>
    </main>
  )
}
