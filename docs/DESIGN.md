# RustGit design

How the interface looks and behaves today, and the rules that keep it that way.
Where this file and the code differ, the code is right and this file is a bug.

## The idea: a device

RustGit looks like a small instrument on a desk: a plate with a dark display,
keys that are pressed, and a sheet of paper with the lines of the history on
it. Every part has one job and always the same place:

| Part | What it is for |
| --- | --- |
| Display | Where you are and how it stands: repository, branch, what there is to pull and to push, how much has been going on |
| Four keys | What one does all day: fetch, pull, push, commit |
| Three small keys | Search, map, and everything else |
| Paper | The history, and beside its lines whatever is open |

The display is dark in both themes. A key has a face, an edge below it and a
light. The light is on when there is something to do for this key, and blinks
while it is at it. A pressed key goes down at once, like a real one.

In a small window and in the deep workspace the device is one line high
(`app/useCompact.ts`), and the history has the room.

## The lines

Git's history is a set of lines, and RustGit draws them like a wiring diagram:
solid, straight, with a ring for every commit. Each sign means one thing,
everywhere:

| Sign | Meaning |
| --- | --- |
| Line | A branch. The colour belongs to the line, not to the author. The current branch is ink |
| Small ring | A commit |
| Ring with a wide hole | A merge |
| Dot | The first commit |
| Ring with an orange light | The commit that is checked out |
| Empty ring, and dashes that lead to it | The next commit: everything that is not committed yet |
| Line from a ring to the page beside it | This commit is open |
| Five small squares, green and red | How much of a file is new, and how much is gone |

If a new sign needs an explanation beside it, use a word instead.

### The pixel atlas

That is the plain drawing, *Lines* in the settings. The one that RustGit starts
with is the *Pixel atlas* (`features/history/AtlasCell.tsx`): the same lines,
with cut corners, in front of a landscape. Each lane is a stop on the way from
the sea to the stars, with its own colour and picture. Lane 0, the current
branch, is always the fish.

| Sign | Meaning |
| --- | --- |
| Floating island or station | A branch or a tag |
| Small picture in one colour | A commit |
| Fork in the margin | A merge |
| Square | The first commit |
| Orange pointer in the margin | The commit that is checked out |
| Empty block, and dashes that lead to it | The next commit |
| Corners around a commit, and a line to the page | This commit is open |

The landscape is one tile of 1920 px that ends where it begins. It scrolls with
the history, so a long one passes the night sky, the mountains, the lake and the
deep sea again and again, and a short one still fills the window. Every line has
an edge in `--rg-orbit-edge`, and the colours are tested against that edge and
not against the landscape. Searches and contrast themes show no landscape.

## One window

There are no pages to get lost in. The device stays where it is; everything
else happens on the paper.

- **History.** Commits, newest first. The first row is the next commit, and it
  can be written there.
- **A commit, code first.** A click on a row opens its page. The history folds
  back to its lines, which stay in sight at the left and lead on to the next
  commit. What the commit did is the headline; who, when and why stand beside
  it. Below are its files at the left, and all of their code at reading size.
- **The changes** are the same page for the commit that is not made yet: the
  headline is the field for its message, and the files have boxes to stage
  them. Files and code begin at the same place as in every other commit.
- **Map.** The same history from far away: the ends of branches, tags, forks,
  merges and first commits.
- **Side pages.** Stashes, compare, remotes, worktrees, repositories, settings
  and the shortcuts lie over the paper. Escape closes them.
- **Activity.** What Git is doing and did, at the lower edge, when it is asked
  for.

What a key says and does follows from the state of the repository
(`app/nextStep.ts`). *push* gets the new commits first when both sides have
some, and becomes *publish* for a branch that is only here. *commit* commits;
without a message it opens the changes and puts the keyboard into the headline,
and the second time it says what is missing. While a merge, rebase, cherry-pick
or revert is under way, a banner says what is left to do
(`thread/OperationBanner.tsx`).

## Colour

All colours are tokens in `styles/tokens.css`; components never contain a
colour value. The light theme is the device in pale grey, the dark one the same
device in anthracite. The deep workspace is the dark theme with the light down.

- **Orange means now.** It is the key for the next commit and its ring, the
  light on a key, the commit that is checked out,
  and the one button that helps in a dialog, a page or a banner. A second
  orange button in the same view is a mistake.
- **Ink means here.** The file, the page or the position that is chosen stands
  in the colours of the text turned round (`rg-chosen`).
- Green, red and amber text means success, danger and attention, always beside
  a word or a sign. Nothing is said by colour alone.
- The two sides of a conflict are never green or red: both are right.
- On the meter a square is a day, in the colour of who committed. Where several
  did, two colours are mixed into one, always the same for the same two people, and
  a day of three or more is white. The first three
  colours are blue, gold and rose, which look as different as small squares can
  and mix to green, purple and orange. More commits are
  brighter. The names, with their colours, stand beside the pointer. No square
  has an outline: the one that is pointed at gets lighter, and today looks like
  any other day.
- Lines keep apart for all common kinds of colour blindness.

`styles/tokens.test.ts` reads the file and fails when a pair gets too weak:
4.5:1 for text and code on every background they can stand on, 3:1 for lines
and controls. In a contrast theme of Windows, the system colours take over;
the last part of `styles/index.css` lists what is needed for that.

## Type

- **Geist** for everything that people write and read.
- **Geist Mono** for code, ids and the small print of the display, without
  ligatures: a diff shows the characters that are in the file.
- **Geist Pixel** for the letters of the display, and only there. It is drawn
  dot by dot, so `styles/pixels.ts` picks sizes (`--rg-pixel`,
  `--rg-pixel-large`) at which every dot is a whole number of pixels on this
  screen, and `.rg-pixel` / `.rg-pixel-large` grow their line height
  (`max(28px, calc(var(--rg-pixel) * 1.07))` and
  `max(56px, calc(var(--rg-pixel-large) * 1.07))`) so scaled displays such as
  0.9×, 1.35× or 1.75× never clip vertically.

One headline per page: the summary of the open commit, or the message you are
writing. Longer ones are set smaller. Figures that change or stand in columns
get `rg-figures`.

The files are the unchanged ones of the npm packages named in
`styles/fonts.css`. The browser reads a file only when a character from its
range is on the screen.

## Size

Two workspaces (`stores/preferences.ts`): **quiet**, rows of 34 px and code at
14 px, and **deep**, rows of 28 px and code at 12.5 px. Sizes come from tokens
(`--rg-row`, `--rg-line`, `--rg-control`), never from a component.

The interface works from 900 × 560 at 100 % up to 150 % in the same window.
What does not fit goes in this order: the meter, the columns of a row, the
words on the keys. In very narrow windows a page takes the place of the lines.
Anything that can be clicked is at least 24 × 24 px.

Every commit and the changes share one grid, so going from one to the next
moves nothing sideways. That is why the room for a scroll bar is always kept
free (`scrollbar-gutter`), whether there is something to scroll or not.

## Motion

Motion answers an action and shows what changed. The only thing that moves by
itself is the sign that Git is still working.

- Two durations, 120 and 180 ms, and one curve. They are tokens, and
  `styles/motion.test.ts` refuses others.
- The layout is final in the first frame; the picture catches up. Keys and
  clicks are never held back. Closing is immediate.
- Rows that slide and the `SegmentedControl` thumb stand on whole pixels in
  every frame (`wholePixelEasing` with `translate3d`): their text stays sharp,
  and without a graphics card they take half as long to draw. When layout
  cannot be measured (such as jsdom) or motion is reduced, the active segment
  falls back to a static `.rg-key`.
- Floating surfaces pair translate with a subtle micro-scale (`rg-rise` for
  dialogs, `rg-drop` for palette and popovers, `scale(0.985) → 1`), with
  `@starting-style` and `allow-discrete` scoped to open states so closing stays
  immediate.
- Small feedback layers stay opacity/transform-only: checkbox and radio marks
  pop in (`rg-check-pop`), copy checks use `.rg-check-anim`, highlight and
  row-flash overlays fade with `.rg-reveal-layer`, simple fades use
  `.rg-fade-anim`, interactive tiles press with `.rg-tile-press`, and the open
  commit connector grows with `.rg-line-grow` (`scaleX(0 → 1)` from the left).
- Text that says "loading" appears after 200 ms, so quick answers do not
  flicker.
- The setting *Reduced*, or the wish of the system, turns movement off. Signs
  that say "still working" then pulse in place.

## Weight

RustGit has to stay light on a computer without a graphics card. These rules
are why it does:

1. Move and fade only with `transform` and `opacity`. Never animate a size,
   a shadow, a filter or a gradient.
2. No blur behind surfaces, no glow, no animated background. The depth of a
   key is a second, solid shadow without blur. An overlay is a plain colour.
3. Lists render what is on the screen and a few rows more
   (`thread/threadWindow.ts`, `components/useVirtualRows.ts`). The files of a
   commit are read when they come close to the window, and each starts with
   250 lines.
4. Repeated squares are one SVG path per colour, never one element each.
5. The landscape of the atlas is a background of one element, and a commit takes
   its picture from one sheet for the whole history. Nothing listens to
   scrolling, and nothing is drawn again while the history stands still.
6. No component library, no animation library, no icon font. A new dependency
   needs a reason that outweighs its size.
7. A query that nobody looks at is forgotten after 60 to 90 seconds.
8. The meter shows what the history has read. For the weeks that are shown at
   first it reads up to 1,200 commits, and further only when somebody turns it
   back. It asks GitHub for the account of an author only when the pointer
   rests on one of their days.

## Words

- Say what happens, in plain words: "Read everything again", not "Refresh".
  Git's own words stay where people know them: commit, branch, stash, rebase.
- A button names the action, and the message afterwards uses the same word.
- An error says what is wrong and what helps. Git's own output follows below.
- Ask before something is lost, and name what is lost. Everything else happens
  at once, with *Undo* where Git can undo it.
- "History" and "Map" are the names of the views. The code's words *thread*,
  *loose end*, *fold* and *sheet* do not appear in the interface.

## Keyboard and screen readers

- Everything works without a mouse. `app/shortcutReference.ts` lists the
  shortcuts, and a test compares it with what the app handles.
- Focus is always visible and never lost: when the element that had it goes
  away or something lies over it, `app/useKeyboardHome.ts` moves the focus to
  the place it belonged to.
- Rows are items of a tree, with their position and a complete label. With a
  page open, the arrows go from commit to commit and Enter goes into the page.
- The index of the changes is for the pointer only. The list beside it says and
  does the same for the keyboard and for screen readers.

## Parts to use

Before building something new, look in `components/`: `Button`, `IconButton`,
`Checkbox`, `Input`, `Select`, `Picker`, `Menu`, `Popover`, `Dialog`,
`ConfirmDialog`, `Page` with `Section` and `Field`, `ErrorNotice`, `EmptyState`,
`SegmentedControl`, `Splitter`, `FolderField`, `PathText`, `CopyButton`,
`CloseKey`, `Kbd`. The keys of the device are `DeviceKey` and `SmallKey` in
`app/`.
