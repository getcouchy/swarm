---
type: tech-design
status: Ready
date: 2026-11-29
author: claude-architect-1
---
# Notes: technical design

How [the spec](spec.md) is built. A made-up feature, complete in every part a pm tick checks, for the tests.

## Related

- [The spec](spec.md)
- Work item: COU-17

## Plan card

| | |
| --- | --- |
| Packages | 3, in build order: 1 notes in the API · 2 the notes list · 3 a note's page |
| Pull requests expected | 3 (3 to 4) |
| Shared pieces built first | The note card: the list and the page (2 places) |
| Widest fan-out | 2, the notes list: 6 files |
| New rules or checks | none |
| Changes to the API | `GET/POST /notes` |
| What the spec costs most | A note's page; cutting it saves one PR |

## Patterns

App rules 7 and 8.

## Contracts

### Note

```ts
// app/src/notes/types.ts
export type Note = { id: string; text: string };
```

### Notes list model

```ts
// app/src/notes/notesList.model.ts
export type NotesListModel = {
  notes: Note[];
  // ### is not a heading inside a code block
  open(id: string): void;
};
```

## Shared pieces

None.

## Proposed issue sequence

### 1. Store notes in the API

Labels: area/api
Waits on: nothing
Contracts: Note

When this merges the API keeps notes: `GET /notes` lists them and `POST /notes` adds one.

#### Scope

- A migration for `notes`, the queries, a `notes` service and the two routes.

#### Not in this item

Any screen (items 2 and 3).

#### Acceptance

- "A note you add is in the list."

#### Design

API conventions in `CLAUDE.md`.

Fan-out: about 6 files (`grep -rl notes api/internal | wc -l`).

#### Verify

Integration tests through `internal/testenv`.

### 2. Show the notes list

Labels: area/app, platform/ios, platform/web
Waits on: 1, COU-12
Contracts: Note, Notes list model

When this merges Library has a Notes tab listing every note.

#### Scope

- `notesList.model.ts`, `NotesList.view.tsx`, the tab registered.

#### Not in this item

A note's page (item 3).

#### Acceptance

- "Notes lists every note, newest first."

#### Design

App rules 7 and 8.

Fan-out: 6 files (the model, the view, their tests, the tab, the hooks).

#### Verify

Model tests; simulator flow `notes.yaml`.

### 3. Open a note on its own page

Labels: area/app, platform/ios, platform/web
Waits on: 2
Contracts: none

When this merges choosing a note opens its page.

#### Scope

- `NotePage.view.tsx`, registered as a page.

#### Not in this item

Editing a note.

#### Acceptance

- "Choosing a note opens it."

#### Design

App rule 5.

Fan-out: 3 files.

#### Verify

A screen test of the page.

## Tests

Models and views as each entry says.

## Not doing

Editing notes.

## Decisions

None.

## As built
