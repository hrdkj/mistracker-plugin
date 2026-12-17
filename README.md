# Mistracker for LearnHarness

A mistake tracker that fills itself while you practice.

When the LearnHarness **practice agent** concludes a problem where your answer exposed
a real gap in your thinking, it drafts one mistake entry: what concept you missed, *why*
it happened and *how to avoid it* next time. You change it right on the card if you
want, then **Save** or **Dismiss** it in the session. Saved entries live in a **Mistracker**
view, with a box for each subject. Open a box to see that subject's table, built for a quick
review before an exam. A search box finds entries by every word you type, in any order,
across all of their text.

![A proposed mistake entry in a practice session](docs/card.png)

![The Mistracker library, with a box for each subject](docs/subjects.png)

![One subject's mistakes in the library](docs/library.png)

## What gets proposed (and what doesn't)

The agent is told to stay quiet unless the miss is worth remembering:

| Your answer | Proposal? |
|---|---|
| A conceptual gap, a misapplied method, or a missing fact or formula | One entry |
| A one-off arithmetic slip or typo | No |
| A mistake you caught and fixed yourself before answering | No |
| A correct answer, but with a clearly worse method than the standard one | One entry (Better method) |
| A correct answer with a sound method | No |

One entry per problem, for the bigger gap, and only after the agent concludes it. When an
answer shows two separate gaps that are both major, you get one entry for each, never more
than two. Each entry covers one gap. The agent reuses
your existing subjects where they fit, so entries group cleanly. It never mentions the
tracker in its replies; the card is the only trace.

Each entry has:

- Subject and concept (the concept renders Markdown and LaTeX)
- Cause: Misconception, Mix-up, Never learned, Forgot, Didn't apply, Wrong steps or
  Better method. The practice agent picks it to match the miss class it gave when
  concluding. Its chip is colored by the kind of fix: rose for a wrong idea
  (Misconception, Mix-up), amber for recall (Never learned, Forgot, Didn't apply), blue
  for Wrong steps and green for Better method
- Why it happened: the exact step you took and the wrong assumption behind it, in one or
  two first-person sentences
- How to avoid it: the cue in a problem that should trigger the fix and what to do when
  you see it, in one or two plain sentences (Markdown, LaTeX math and code blocks
  supported in every note)
- The problem statement and a link back to the session. Long problems are clipped to
  about six lines in the library, with a **Show more** toggle

Each subject box shows the subject's first letter on its own colour until you choose a
picture for it (see below). Click a box to open that subject, and **All subjects** to go back. A search
looks through every subject, wherever you start it. With only one subject, or fewer than
eight saved mistakes, the library skips the boxes and shows the tables.

To see every subject's table on one page, click **Show list**; **Show boxes** brings the
boxes back, and your browser remembers which you chose. In the list, click a subject's
header to fold it away, or use **Expand all** and **Collapse all**. Your browser remembers
which subjects you folded, and a search still shows matches inside them.

To change a subject, click the pencil on its header. **Edit subject** lets you:

- rename it. Typing an existing subject's name (say, "Machine Learning" for "ML") merges
  the two, and the merged subject keeps its own picture unless you choose a new one here
- choose its picture from the built-in set, or type any emoji (🧠, 🦠, 🎻) in **Or an emoji**
- choose its colour

**Letter** and the first colour go back to the defaults. A preview at the top shows the
result as you choose. The choices are saved with your entries, and a rename keeps them.

![Choosing a picture and colour for a subject](docs/edit-subject.png)

### Editing a mistake

Every entry is editable where you read it: on the session card, in the library table and in
**To review**. Each field shows as it will look, with Markdown, math and code rendered. Click
the text to change it: it turns into its source (`**bold**`, `$x^2$`, `` `code` ``) with the
cursor where you clicked, and it renders again when you click away. Your change saves at that
moment; there is no separate Save step for edits.

- **Enter** finishes the concept or subject. In *why it happened* and *how to avoid*, Enter
  adds a line and **Ctrl+Enter** (**⌘ Enter** on a Mac) finishes.
- **Escape** throws away what you typed in that field.
- The subject and the cause are menus: click the chip and pick another. **New subject…**
  at the end of the subject menu lets you type one.
- In the library, the pencil on a row outlines everything you can change and shows the
  entry's subject, so you can move it to another subject. It turns off when you click
  outside the row, press **Escape**, or use another row's pencil.
- If a change can't be saved, the field keeps your text, marks it in red and tells you why.
  Click it to try again.

Editing is worth the few seconds: putting the mistake in your own words is part of learning
from it.

Dismiss and Delete can be undone. A dismissed proposal keeps an **Undo** link on its
session card, and a deleted entry collapses to an **Undo** row in the library and on its
session card. Dismissed and deleted entries are kept for 7 days, then removed for good the
next time LearnHarness starts. Proposals you never save or dismiss are removed the same way,
7 days after they were proposed. Imported drafts (below) stay until you review them.

## Your writing style

In Mistracker's settings (**Settings → Community plugins → Mistracker**), **Writing style**
takes your own instructions for how entries should read: tone, length, language, or anything
to always include ("Write in Spanish", "Keep each note under 20 words", "In How to avoid, give
a quick check I can do on paper"). Your style goes after the built-in rules, which you can
read under **Show the default writing rules**. It changes how entries are written, never when
one is proposed or which fields it has. It applies to the practice agent's next proposals,
to imports and to rewrites. **Save style** applies it. **Reset to default** only clears the
box: nothing changes until you select **Save style**, and **Undo** brings your text back
until then. Once saved, entries written in your old style are offered a rewrite (see below).

## Import from practice sessions

**Import from practice sessions** in the settings finds finished practice problems where you
had a real miss (not a slip, and not dismissed) but got no mistake entry, for example sessions
from before you installed Mistracker. **Find problems** only reads your sessions. **Draft N
entries** then asks a model to write one entry per problem from its transcript, or to skip a
problem with nothing worth recording.

Drafts wait under **To review (N)** at the top of the library. Change anything in place, then
**Save** or **Dismiss**. The section is folded by default so your saved mistakes stay in view; click its
header to open or close it. Your browser remembers the choice, and the section opens by
itself when an import or rewrite finishes with new drafts. Nothing is saved without you. Each problem is drafted at most once, even after
you dismiss its draft. A draft that failed is tried again on the next import.

Drafting and rewriting use the **Drafting model** in the settings. If you don't pick one,
they use a model from your LearnHarness settings: your **Strong** model, or your **Cheap**
model if no Strong model is set. The settings name the model that will be used. Each drafted
or rewritten entry is one model request, which can cost money on paid connections.

## Rewrites after a release or a style change

Each entry remembers which version of the writing rules and which writing style it was
written in. When a release changes the rules, or you change your style, the library offers
**Suggest N rewrites** for the entries written under the old ones. Each suggestion shows the
current and suggested text side by side under **To review**. Change the suggestion in place
if you want, then **Accept** it or **Keep current**. Rewrites change the concept, why and how to avoid; the subject
and cause stay as they are. The model reads the original session when it is still there, so
the facts stay right. If you edit an entry's concept, why or how to avoid while its suggestion
waits, the suggestion is dropped so it can't replace your edit; the next **Suggest N
rewrites** offers the entry again.

## Export and import

Mistracker's settings (**Settings → Community plugins → Mistracker**) can export every
saved entry:

- **Export Markdown:** one file grouped by subject, with each entry's concept, cause, date,
  problem, why and how to avoid. Read it before an exam or give it to an AI to quiz you.
- **Export JSON:** an exact copy of every saved entry, for backups.

**Import JSON** reads a JSON export back in. New entries are added. An entry you already have is
replaced only if the export's copy was edited more recently; otherwise it is skipped.
Problems whose entries came from **Find problems** stay drafted, so restoring a backup
doesn't draft them again.

## Install

Requires LearnHarness **0.6.0** or newer.

1. Download `mistracker-<version>.zip` from the
   [latest release](https://github.com/hrdkj/mistracker-plugin/releases/latest).
2. Extract it into your **plugins directory**, the path shown in
   LearnHarness **Settings → Community plugins**. You should end up with
   `<plugins-directory>/mistracker/dist/manifest.json`.
3. In **Settings → Community plugins**, click **Refresh** and enable **Mistracker**.
4. Start a **Practice** session. Mistracker appears in the sidebar.

To update from 0.3.0 onwards, click **Check for updates** in Mistracker's settings, then
**Update**, and restart LearnHarness. Nothing is downloaded until you click Update. Older
versions update by hand: replace `mistracker/dist/` with the new version and restart.
Either way, your entries live in the sibling `mistracker/data/` folder and are kept.

**Update** checks the download against the release's checksum before installing it. When a
new version needs a newer LearnHarness than your installed Mistracker asks for, Mistracker
says which version it needs, because it can't tell which LearnHarness you have and the new
version might not load on an older one. Check the version under **Settings → General** in
LearnHarness, update LearnHarness if you need to, then select **I have LearnHarness X or
newer, update** to install it.

> Community plugins run with the same access as LearnHarness itself. Install code you trust.

## Build from source

Needs Node 22.2 or newer and a LearnHarness checkout next to this repository at `../learnharness`
(used only to generate the type-only plugin SDK).

```sh
npm run sdk            # generate .sdk/ type definitions from ../learnharness
npm ci
npm run lint && npm run typecheck && npm test
npm run build          # writes dist/
npm run install-dev    # copies dist/ into ../learnharness/data/plugins/mistracker
npm run package        # writes release/mistracker-<version>.zip
```

CI runs the same typecheck, tests and build on every pull request, generating the SDK from
LearnHarness at the tag in `.github/actions/setup/action.yml` (kept at `minAppVersion`). Pushing
a `vX.Y.Z` tag that matches `manifest.json` and `package.json` builds the zip and publishes the
GitHub release.

`install-dev` respects `LH_DATA_DIR` if you use a different learning-data profile.
Restart the app after installing changed code; LearnHarness has no plugin hot reload.

When you change how entries are written (`WRITING_RULES` in `src/instructions.ts`), bump
`WRITING_FORMAT` in `src/contract.ts` in the same release. That is what makes the library
offer rewrites for entries written under the old rules.

## Known limits

- **Practice sessions only.** Teaching sessions (probe → plan → teach) don't propose
  entries.
- **No images.** Entries keep the problem statement text, not screenshots.
- Saving or dismissing changes only Mistracker's own data. The agent's original tool
  result stays in the transcript unchanged.
- No spaced review yet.

## Ideas

- Attach images to entries, which needs host-provided plugin file storage.
- Turn saved mistakes into flashcards with the Flashcards plugin.

## License

[AGPL-3.0-only](LICENSE), the same as LearnHarness.
