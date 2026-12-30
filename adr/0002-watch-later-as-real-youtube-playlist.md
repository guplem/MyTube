# 2. Watch Later is a real YouTube playlist managed from the app

Status: Accepted

## Context

YouTube's special "Watch Later" playlist is not readable via the API. We need a
Watch Later the app can read and edit. Options are compared in PLAN.md section 1.

## Decision

Use a normal YouTube playlist that the app creates and edits (PLAN.md option C).
This requires the `youtube` write scope.

## Consequences

- The list syncs with the user's real YouTube account and phone app, and the app
  can add and remove items from within the UI.
- The OAuth consent screen asks for "Manage your YouTube account," a scarier
  sensitive scope. One scope (`youtube`) still covers both read and write.
- Watch history stays app-managed (a per-user Sheet), separate from this, to keep
  it out of YouTube's recommendations (PLAN.md sections 2 and 6).
- The user can delete the playlist in the YouTube app. When a Watch Later read or
  save fails, `src/server/youtube.ts` asks YouTube whether the playlist still
  exists (`forgetDeletedWatchLater`). If it is gone, the app forgets the stored
  id: the list opens empty, and the next save creates a new playlist. Any other
  failure keeps the id.
- One playlist can hold the same video twice, so a removal deletes every copy.
