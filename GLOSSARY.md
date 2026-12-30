# Strandline

A social link-saving app on atproto. It combines links people deliberately saved with links they posted on Bluesky.

## Language

### Links

**Link**:
A web page, identified by its normalized URL. Many saves and shares can point at one link.
_Avoid_: Article, page, URL (when the grouped thing is meant)

**Original URL**:
The exact URL a person saved or posted, before normalization.

**Page title**:
The title the web page gives itself.
_Avoid_: Title (unqualified), article title

**Saver's title**:
A title attached to one person's save of a link. It belongs to that save only.
_Avoid_: User title, custom title

### Activity

**Save**:
A public record in which an account deliberately keeps a link. Community bookmarks and Semble URL cards are both saves.
_Avoid_: Bookmark (that is one record format), card, post

**Share**:
A link that appears in an account's own top-level Bluesky post. A post containing three links is three shares. Pages say an account "posted" a link, because "shared" is easily misread as "saved".
_Avoid_: Save, post (as a noun for the link)

**Annotation**:
A companion record that adds a saver's title, description or note to a community bookmark by the same account.

**Note**:
What a saver wrote about their own save, in a kipclip annotation or a Semble note card.
_Avoid_: Description (often the page's own, copied by an app)

**Comment**:
Something a person said about a link, shown under their name: a save's note or the text of a shared post.
_Avoid_: Reply, caption

**Source**:
The record format a save came from: community or Semble.

### People

**Member**:
An account that has been let in, and can sign in whenever it likes.
_Avoid_: User, subscriber

**Hidden**:
Said of an account, domain or link that whoever runs Strandline keeps off every shared page.
_Avoid_: Blocked, banned, deleted

**Waiting**:
Said of an account that has signed in but has no place yet.
_Avoid_: Pending, invited

### Views

**Popular**:
Links saved recently by at least two distinct accounts, ranked toward the most recent. Shares do not count.
_Avoid_: Trending, top

**Friends feed**:
Links saved or shared by accounts the viewer follows on Bluesky.
_Avoid_: Timeline, following
