# 0008. Review diffs render in the browser with Shiki and Tree-sitter, loaded lazily

- Status: accepted
- Date: 2026-12-03
- Spec section: docs/spec/10-review.md

## Context

The review page (10) shows a PR's diff with syntax colours that survive multi-line constructs, word-level change marks, context expansion, and method folding (Baton B8.3, B8.4). Axiom's document viewer already uses `rehype-highlight` (highlight.js), which colours a fragment at a time and has no parse tree. The rest of Axiom must not pay for review-only code.

## Decision

- **Highlighting: Shiki** (owner, 2026-12-03), in a lazy chunk loaded only by the review page. It highlights the whole file at head (and at base for removed lines), then cuts the tokens into diff lines; each token carries both `github-light` and `github-dark` colours so a theme switch costs nothing. Languages as B8.3, loaded on demand per file type. Results are cached in browser memory per `sha:path` for the visit. Lines over 8,000 chars stay plain.
- **Folding: `web-tree-sitter`** with the WASM grammars for Java, TypeScript, TSX, JavaScript, Python, Go and Rust, in its own lazy chunk, served from Axiom's static files (no CDN). Parsed once per file version.
- **Diff model: our own code.** Parsing unified patches into hunks and rows, gaps, split pairing, whitespace-insensitive merging and word diffs is small and specific enough to own; the word diff uses a tokenised LCS rather than a dependency.

## Alternatives considered

- **highlight.js everywhere.** Already a dependency, but per-fragment highlighting breaks multi-line strings and comments in a diff, and it gives no tree for folding.
- **Server-side highlighting** with results stored: a second reader would not re-highlight (B16.3), but Axiom has one reader, and it would add Shiki to the server. Can be revisited (the owner said "might change later").
- **A diff library** (`react-diff-view`, `diff2html`): neither supports per-token two-theme colours merged with word marks, folding rows, or Baton's gap rules without patching around them.

## Consequences

- The review page's first open of a file type loads Shiki's core plus that grammar; folding loads Tree-sitter and one grammar. The rest of the app's bundle is unchanged.
- Kotlin does not fold (no WASM grammar), as in Baton.
- The WASM grammars are copied into the web build; their versions are pinned with the package.
