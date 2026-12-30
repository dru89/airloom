/** Notes that automations write on every save, which say nothing about the link. */
const BOILERPLATE = [/^For each bookmark created in action \d+, add a Kipclip annotation$/, /^Added by Airglow\.$/, /\bby Airglow automation\b/]

/** SQL for the accounts whose comments a viewer sees. Anyone else could put words on a popular link by saving it. */
export const COMMENTS_SHOWN = '(did = @viewer OR did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer))'

/** What someone said about a link in a note or post, or null if it says nothing the title doesn't. */
export function commentFrom(words: string | null, pageTitle: string | null): string | null {
  const comment = words?.trim()
  if (!comment || comment === pageTitle?.trim() || BOILERPLATE.some((pattern) => pattern.test(comment))) return null
  return comment
}
