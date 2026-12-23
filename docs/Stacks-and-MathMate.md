# Stacks and MathMate

Stacks and MathMate are separate local-first projects. They share an interest in books,
mathematics and AI-assisted reading, and they use a similar Tauri/React/Rust stack, but they are
built around different primary goals.

## MathMate: AI tutoring first

MathMate is an AI math tutor focused on pedagogy. Its main interface is the chat, and its design is
driven by research on how AI tutoring can support or undermine learning. Guardrail choices such as
the Socratic hint ladder, attempt-first gating and visible reasoning traces are central to the
product. The PDF textbook viewer and library support the tutoring workflow as a secondary feature.

MathMate is intended for Socratic study and research-informed pedagogical methods, and its feature
decisions are made with those learning outcomes in mind.

## Stacks: reading and organization first

Stacks takes the opposite approach. Its primary goal is the PDF reader and library organization:
cataloging, search, subject navigation, reading position, annotations, bookmarks, citations, the
reading shelf and local Obsidian chapter links. The AI features are a secondary reading assistant
for asking questions about the current book, page or selected passage.

Stacks makes no pedagogical claims and does not try to enforce a particular study method. Its Ask
features are not a tutor, do not gate answers behind attempts or hint ladders, and are not designed
around Socratic questioning or learning-outcome research. They are optional tools for querying
local library context and, when configured, the OpenRouter model selected by the user.

## At a glance

| | MathMate | Stacks |
| --- | --- | --- |
| Primary goal | AI math tutoring and pedagogy | PDF reading, library organization and annotation |
| Main interface | Chat / tutoring sessions | Catalog and PDF reader |
| AI role | Central; tutoring guardrails and hint ladder | Optional secondary reading assistant |
| PDF viewer | Supports textbook-based tutoring | Core application surface |
| Pedagogical stance | Explicit, research-informed and opinionated | No pedagogical position or constraints |
| Library focus | Built-in open textbook catalog for projects | Reads the user's own configured PDF folder |
| Desktop shape | Native-first Tauri tutor app | Local HTTP daemon + browser SPA, with an optional Tauri shell |

The projects can share ideas or code patterns, but neither depends on the other. This document
describes the product distinction; it is not a compatibility or integration contract.
