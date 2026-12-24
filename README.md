<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/banner-light.png">
    <img src="docs/banner-dark.png" alt="Mistracker for LearnHarness" width="380">
  </picture>
</p>

<p align="center"><strong>A mistake tracker for LearnHarness that fills itself while you practice.</strong></p>

<p align="center">
  <a href="#why-track-mistakes">Why track mistakes</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#settings-and-backups">Settings & backups</a> ·
  <a href="#install">Install</a> ·
  <a href="#build-from-source">Development</a>
</p>

When a LearnHarness **practice agent** concludes a problem and spots a real gap in your reasoning, it proposes a structured mistake card right inside the session. Tweak any field in place if you want, click **Save**, and review every entry later in a searchable library organized by subject.

| Feature | What it gives you |
|---|---|
| **In-session proposals** | Captures the concept, *why* your reasoning slipped, and *how to avoid* it right below the concluded problem |
| **Actionable causes** | Color-coded tags separate wrong ideas, recall slips, wrong steps, and clunkier correct methods |
| **Live inline editing** | Click any title, note, subject, or cause to edit Markdown and LaTeX right where you read it |
| **Subject library** | Organized subject boxes, folded lists, instant multi-word search, and customizable subject icons |
| **Past sessions & backups** | Import missed problems from older sessions, customize the writing style, and export to Markdown or JSON |

## Why track mistakes?

Grinding dozens of similar practice problems hoping your score improves is slow because repeating the surface steps hides *why* a breakdown happened. Fixing the underlying gap lets five focused problems teach you more than a hundred variations of the same drill.

Every entry is designed around four questions that make practice compound:

- **What was being tested?** Pinning the exact concept turns a missed question into a searchable pattern rather than a forgotten chat.
- **What kind of breakdown happened?** Separating a misconception from a memory lapse—or noticing a clumsy **Better method** even when you got the right answer—keeps lucky guesses from slipping by.
- **Why did it happen?** Tracing the exact wrong assumption exposes what caused the step to break.
- **How will you avoid it next time?** Writing a concrete cue and rule gives your brain something actionable to check the next time that pattern appears.

Putting those fixes into your own words is where the learning sticks, and once asking those four checks becomes automatic, you make far fewer repeat mistakes.

## How it works

### 1. Proposed right in your practice session

While you practice, the agent stays quiet for minor slips and steps in only when a real gap shows up after a problem is concluded:

| Your answer | Proposal? |
|---|---|
| A conceptual gap, a misapplied rule, or a missing fact or formula | One entry |
| Two separate major gaps in one problem | Two entries (one per gap, at most two) |
| A correct answer reached with an awkward or error-prone method | One entry (**Better method**) |
| A mistake you caught and fixed before submitting | No |
| A one-off arithmetic slip or typo | No |
| A sound answer with a solid method | No |

Each card drafts the concept, subject, cause, **Why it happened**, and **How to avoid** (with full Markdown, LaTeX math, and code highlighting). Click **Save** to file it, **Dismiss** to skip it, or click any line on the card to rewrite it in your own words first—clicking **Save** keeps your edits, and **Dismiss** leaves an **Undo** link on the card for 7 days. The agent never breaks flow to talk about the tracker unless you ask.

<p align="center">
  <img src="docs/session-card.png" alt="A proposed mistake card inside a LearnHarness practice session">
</p>

### 2. Organized by subject, tagged by fix

Open **Mistracker** in the sidebar to see your saved mistakes grouped by subject. Each box displays its subject's custom icon, emoji, or initial on a distinct color, along with new additions from the past week. With only one subject or fewer than eight saved mistakes, the library skips the boxes and shows the table directly.

- **Switch views freely.** Use **Show list** and **Show boxes** to toggle between cards and an expanded multi-subject view, or fold subjects with **Expand all** and **Collapse all** (your browser remembers your layout).
- **Search everywhere at once.** **Search mistakes** matches every word you type—in any order—across concepts, problem statements, notes, causes, and LaTeX source.
- **Jump back to the context.** Long problem statements clip cleanly with **Show more**, and each row's **Open session** button takes you straight back to the practice chat where the mistake happened.

<p align="center">
  <img src="docs/subjects.png" alt="Mistracker subject overview showing Deep Learning, Machine Learning, and Neuroscience boxes">
</p>

Every entry carries one of seven causes, tinted by the kind of repair it needs:

- **Wrong idea (rose):** `Misconception`, `Mix-up`
- **Recall & cues (amber):** `Never learned`, `Forgot`, `Didn't apply`
- **Execution (blue):** `Wrong steps`
- **Refinement (green):** `Better method`

<p align="center">
  <img src="docs/library.png" alt="Inside a subject table showing color-coded causes, code, LaTeX math, and row actions">
</p>

Click the pencil on any subject heading to open **Edit subject**: rename a subject (or type an existing subject's name to merge two together), pick a built-in icon or custom emoji, and choose a color. Choosing the first picture (the subject's first letter) and the first swatch returns to defaults.

<p align="center">
  <img src="docs/edit-subject.png" alt="Edit subject dialog for picking an icon, emoji, color, or merging subjects" width="760">
</p>

### 3. Edit in place

Every mistake is editable right where you read it—on a session card, inside any library row, or in **To review**. Click any text to switch to its Markdown or LaTeX source with your cursor placed where you clicked, then edit directly:

- **Enter** saves and finishes any field (and exits a row's **Edit** mode too).
- **Ctrl+Enter** (**⌘ Enter** on Mac) or **Shift+Enter** adds a newline inside **Why it happened** and **How to avoid**.
- **Escape** discards changes inside an open field; pressing **Escape** again (or clicking away) turns off row edit mode.
- **Menus & moves.** Click a **Subject** or **Cause** chip to switch it from the menu, or pick **New subject…** to create one. Use a row's **Edit** pencil to outline every editable part and reveal its subject chip when moving an entry to another subject.
- **Safe saves & Undo.** If an edit fails validation, the field keeps your text, marks the border in red, and shows why. Deleted entries collapse to a 7-day **Undo** bar in the library and on their session card; unclaimed proposals expire after 7 days as well.

<p align="center">
  <img src="docs/inline-edit.png" alt="In-place editing of a row inside Mistracker showing live Markdown source">
</p>

### 4. Review them with the practice agent

Ask the practice agent about your saved mistakes, and it reads them to quiz you. For example:

- "Drill me on my weak spots."
- "My Deep Learning exam is next week. Quiz me on all my Deep Learning mistakes, one at a time."
- "What did I get wrong about dropout before? Give me a problem on it."

The agent first lists the matching mistakes in short form, one line each, so a whole subject fits at once. Before each question, it reads that mistake's full **Why it happened** and **How to avoid**. It only reads saved mistakes; proposals you haven't saved and ones you dismissed or deleted stay out. Nothing is changed.

The agent never looks at your saved mistakes unless you ask, so ordinary practice sessions stay the same.

## Settings and backups

Open **Settings → Community plugins → Mistracker** to tailor how entries are written, catch up on older sessions, or export your library:

- **Writing style:** Add custom instructions for length, tone, language, or checks to include after the built-in format rules (**Show the default writing rules**). Click **Save style** to apply it to future sessions, imports, and rewrites (**Reset to default** stages a reset with an **Undo** until you save).
- **Import from practice sessions:** Click **Find problems** to scan past sessions for concluded problems with real gaps that don't have an entry yet, then **Draft N entries** to generate candidates in **To review**. Each problem is drafted at most once, and nothing is saved until you click **Save** (imported drafts stay until reviewed). If three requests in a row fail, for example because a key is wrong, the import stops; click **Find problems** again to draft the rest.
- **Rewrites:** Whenever you change your **Writing style** or a release updates the built-in writing rules, Mistracker offers **Suggest N rewrites** for older saved entries, letting you inspect changes side by side and pick **Accept** or **Keep current**.
- **Drafting model:** Pick a dedicated model for imports and rewrites, or leave it on **Use default** to follow your LearnHarness conversation default (falling back to your **Cheap** model slot if unset). Each drafted or rewritten entry makes one model request.
- **Export & import:** **Export Markdown** produces a clean study sheet grouped by subject that you can read before an exam or paste into an AI to quiz you. **Export JSON** saves a complete backup: saved entries, drafts and rewrites you haven't decided on, subject icons and colors, your writing style and drafting model, and which past problems were already checked. Only dismissed and deleted entries are left out. **Import JSON** adds what's missing and updates entries only when the backup has newer edits, so it never replaces a writing style, model or subject look you already chose here.

*Screenshots use curated practice sessions in LearnHarness's default dark theme.*

## Install

Requires LearnHarness **0.6.0** or newer.

### From Community plugins

1. Open **Settings → Community plugins → Browse** in LearnHarness, select **Mistracker**, and click **Install**.
2. Enable **Mistracker** and start a **Practice** session—the **Mistracker** view appears in the sidebar.

### Manual ZIP install

1. Download `mistracker-<version>.zip` from the [latest release](https://github.com/hrdkj/mistracker-plugin/releases/latest).
2. Extract it into the **plugins directory** shown under **Settings → Community plugins** so you have `<plugins-directory>/mistracker/dist/manifest.json`.
3. Click **Refresh**, enable **Mistracker**, and start a **Practice** session.

### Updating

From **0.3.0** onwards, open **Settings → Community plugins → Mistracker** and click **Check for updates**, then **Update**, and restart LearnHarness. Updates verify the release checksum before replacing `mistracker/dist/` and keep everything in `mistracker/data/` untouched. If a release requires a newer LearnHarness version, Mistracker asks you to confirm (`I have LearnHarness X or newer, update`) before downloading.

> Community plugins run with the same permissions as LearnHarness itself. Only install plugins you trust.

---

## Build from source

Requires Node `22.2` or newer and a LearnHarness checkout alongside this repository at `../learnharness` (used solely to generate type-only `.sdk/` definitions).

```sh
npm run sdk            # generate .sdk/ types from ../learnharness
npm ci
npm run lint && npm run typecheck && npm test
npm run build          # writes dist/
npm run install-dev    # copies dist/ into ../learnharness/data/plugins/mistracker
npm run package        # writes release/mistracker-<version>.zip
```

`install-dev` respects `LH_DATA_DIR`. Restart LearnHarness after installing changes, as plugins are loaded at startup. When modifying `WRITING_RULES` in [`src/instructions.ts`](src/instructions.ts), bump `WRITING_FORMAT` in [`src/contract.ts`](src/contract.ts) so older entries are offered rewrites.

## Known limits

- **Practice sessions only:** Teaching sessions (`probe → plan → teach`) do not propose mistake cards and cannot read your saved mistakes.
- **Text-only problems:** Entries store the problem statement text without attached images.
- **Transcript separation:** Saving or dismissing edits Mistracker's own data; the original tool result remains unchanged in the session transcript.
- **No spaced repetition:** Flashcard scheduling is not built in yet.

## Ideas

- Image attachments once the host exposes plugin file storage.
- Flashcard generation directly from saved entries.
- Pick mistakes in the library and start a practice session on just those.

## License

[AGPL-3.0-only](LICENSE), the same as LearnHarness.
