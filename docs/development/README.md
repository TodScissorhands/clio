# Developing Clio

Working documents for the people, and the AI sessions, that build Clio. To install or use it, start at the [README](../../README.md).

**Start here**

- [PROJECT.md](PROJECT.md): what Clio is, and how it is put together
- [CURRENT-STATE.md](CURRENT-STATE.md): what works, what doesn't and what is next, in full
- [ROADMAP.md](../ROADMAP.md): plans and priorities
- [DESIGN.md](../DESIGN.md): how the interface looks and behaves, and why
- [AGENTS.md](../../AGENTS.md): engineering rules and required checks; [CLAUDE.md](../../.claude/CLAUDE.md) adds rules for AI sessions. Both stay where coding tools look for them.
- [Building from source](../building.md), and [Linux packages](../packaging.md#making-a-release) for making a release

**How it works inside**

- Your books' data: [positions and bookmarks](../reading-position-storage.md), [highlight anchoring](../highlight-anchoring.md), [anchor acceptance](../highlight-native-acceptance.md), [highlight rendering](../highlight-rendering.md)
- PDF: [position lifecycle](../pdf-reading-position-lifecycle.md), [pristine canvases](../pdf-pristine-lifecycle.md), [progressive opening](../pdf-progressive-opening.md), [recolouring](../pdf-cooperative-recoloring.md)
- EPUB: [Foliate integration](../foliate-integration-acceptance.md), [keyboard and focus](../epub-keyboard-focus.md), [wheel input](../epub-wheel-input.md)
