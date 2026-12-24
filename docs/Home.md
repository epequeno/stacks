# Stacks · Project notes

Open this repository’s `docs/` folder with **Open folder as vault** in Obsidian. Start with the [implementation plan](Implementation-plan.md). The notes also work as ordinary Markdown in the repository.

## Design and delivery

- [Catalog and reader](Catalog-and-reader.md) — Design B, B1–B5: find a book, read it, and annotate it locally.
- [Chapter notes](Chapter-notes.md) — Design B9–B11: link one Obsidian folder per book and choose the right chapter file.
- [Citations](Citations.md) — Design B8: open a passage without losing your place.
- [Release checks](Release-checks.md) — fixtures, upgrade checks and end-to-end walkthroughs.
- [Stacks and MathMate](Stacks-and-MathMate.md) — how Stacks differs from the separate MathMate tutoring project.
- [Roadmap](Roadmap.md) — loose direction: now, next, maybe (including cloud sync options).

## Source of truth

These files live **outside** the vault at the repository root. Open them in the repository if Obsidian restricts navigation above the vault root.

- [README.md](../README.md) - run instructions, common `just` recipes and known limitations.
- [PLAN.md](../PLAN.md) - original M1-M4 brief, locked architecture, API and safety constraints.
- [DECISIONS.md](../DECISIONS.md) - rationale, measured baseline and proposed changes.
- [AGENTS.md](../AGENTS.md) - test-first workflow, `just` recipes and verification rules.

## What belongs here

Keep design rationale, implementation plans and reproducible verification notes here. Link new project notes from this page. Keep private excerpts, personal reading notes, local databases, PDF files and vault credentials out of version control. The app must never infer a reading vault from the presence of this project vault.

Only `.obsidian/app.json` is shared. Workspace layouts, plugins and local preferences stay private. No community plugins are required.
