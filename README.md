<img src="public/icons/lantern-v2-192.png" alt="" width="96">

# Lantern

**A quiet place to write a novel.** Lantern is a writing app that runs in your browser, on a
computer, tablet or phone. It keeps your chapters, characters, notes and drafts together, and it
keeps working when your internet connection doesn't.

Each copy of Lantern belongs to one writer. It's a personal project, so there's no public sign-up:
the copy at `lantern.bkbuilds.dev` is private to its author. The code is here for anyone curious
about how it works.

![The writing page: chapters listed on the left, and the opening of a novel in the middle](docs/images/write.jpg)

## What it does

**Write**

- A clean page that fades its toolbars while you type, with a choice of themes or one you design.
- Every keystroke is saved on your device first, then online. You can write offline and it catches
  up later.
- Daily goals, writing streaks, a focus timer, and chapters read aloud.

**Plan**

- Move chapters around on a corkboard and group them into acts.
- Keep scene cards, plot threads and a story timeline.
- Build a **Story Guide** of characters, places and things, link to it from your chapters, and see
  how everyone is related on a map.
- Group novels into a series that shares one guide.

**Revise**

- Go back to earlier versions of any chapter, or save a milestone of the whole book.
- Leave margin notes, set cut passages aside, and search or replace across the book.
- Check spelling and grammar without your text leaving your device.
- Spot repeated phrases, filter words, uneven pacing and missing characters.

**Share and publish**

- Send early readers a private link. They can comment without an account.
- Track which agents and publishers you've queried, what you sent and who owes you a reply.
- Bring in a Word, Markdown or text manuscript.
- Export to Word, PDF, EPUB or Markdown.

## A closer look

**Corkboard.** See the whole book as index cards, and drag them to change the order.

![Six chapter cards on the corkboard, each with a synopsis and its scenes](docs/images/corkboard.jpg)

**Story Guide map.** See how your characters, places and things are connected.

![A map of characters, places and things joined by lines](docs/images/story-guide-map.jpg)

**Plot threads.** Follow each story line through the book and spot the gaps. This one is in
**Parchment**, a light theme.

![Three plot threads drawn as lines of dots across six chapters](docs/images/threads.jpg)

**On your phone.** Read and write anywhere, even offline.

<img src="docs/images/phone.jpg" alt="A chapter open for reading on a phone" width="280">

The novel in these pictures is made up.

## Your writing stays yours

- **You can always take it with you.** Chapters are stored as plain text files, and **Download
  everything** saves all your novels in one zip.
- **It's backed up every night**, and each complete backup is kept for 30 days.
- **It doesn't overwrite your work.** If a chapter was changed on two devices, Lantern asks which
  version to keep.
- **AI is optional.** Lantern works fully without it. If you turn it on, Claude can check your book
  for contradictions, and an AI app you connect can suggest edits. Suggestions wait in a separate
  draft, and none reach your chapter until you accept them.

## Using it

The [user guide](docs/user-guide.md) explains every feature. If you're just starting, these are the
most useful parts:

- [Import a manuscript](docs/user-guide.md#import)
- [Formatting your text](docs/user-guide.md#formatting)
- [Building a Story Guide](docs/user-guide.md#story-guide)
- [Sharing with readers](docs/user-guide.md#review-links)
- [Exporting your book](docs/user-guide.md#export)
- [Connecting an AI app](docs/ai-connector.md)

## For developers

Lantern is built with React and TypeScript and runs on Cloudflare. To try it on your own computer
with local test storage and no Cloudflare account, follow the [development guide](docs/development.md).

The [documentation index](docs/README.md) links to everything else, including
[deployment](docs/deployment.md), [backups](docs/backups.md) and the [roadmap](docs/roadmap.md).
The deployment settings in this repository point to the author's own Cloudflare account.
