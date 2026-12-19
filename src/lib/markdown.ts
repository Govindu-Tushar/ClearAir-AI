export type InlineToken =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: InlineToken[] }
  | { type: "italic"; children: InlineToken[] }
  | { type: "link"; label: string; href: string };

export interface MarkdownListItem {
  indent: number;
  tokens: InlineToken[];
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; tokens: InlineToken[] }
  | { type: "paragraph"; tokens: InlineToken[] }
  | { type: "list"; ordered: boolean; items: MarkdownListItem[] };

export function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function tokenizeInlineMarkdown(
  input: string,
  depth = 0
): InlineToken[] {
  if (!input) return [];
  if (depth > 3) {
    return [{ type: "text", text: input }];
  }

  const tokens: InlineToken[] = [];
  // Matches `code`, **bold**, *italic* (non-space boundary), or [label](url)
  const pattern =
    /(`[^`\n]+`|\*\*(?!\s)(?:[^*]|\*(?!\*))+?(?<!\s)\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        type: "text",
        text: input.slice(lastIndex, match.index),
      });
    }

    const full = match[0];
    if (full.startsWith("`") && full.endsWith("`")) {
      tokens.push({
        type: "code",
        text: full.slice(1, -1),
      });
    } else if (full.startsWith("**") && full.endsWith("**")) {
      tokens.push({
        type: "bold",
        children: tokenizeInlineMarkdown(full.slice(2, -2), depth + 1),
      });
    } else if (full.startsWith("*") && full.endsWith("*")) {
      tokens.push({
        type: "italic",
        children: tokenizeInlineMarkdown(full.slice(1, -1), depth + 1),
      });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2];
      const href = match[3];
      if (isSafeHttpUrl(href)) {
        tokens.push({ type: "link", label, href });
      } else {
        // Render unsafe schemes (e.g. javascript:, data:) as inert plain text
        tokens.push({ type: "text", text: label });
      }
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({
      type: "text",
      text: input.slice(lastIndex),
    });
  }

  return tokens;
}

export function parseSafeMarkdown(markdown: string): MarkdownBlock[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];

  let paragraphBuffer: string[] = [];
  let activeList: { ordered: boolean; items: MarkdownListItem[] } | null = null;

  const flushParagraph = () => {
    if (paragraphBuffer.length === 0) return;
    const joined = paragraphBuffer.join(" ").trim();
    if (joined) {
      blocks.push({
        type: "paragraph",
        tokens: tokenizeInlineMarkdown(joined),
      });
    }
    paragraphBuffer = [];
  };

  const flushList = () => {
    if (!activeList || activeList.items.length === 0) {
      activeList = null;
      return;
    }
    blocks.push({
      type: "list",
      ordered: activeList.ordered,
      items: activeList.items,
    });
    activeList = null;
  };

  for (const rawLine of lines) {
    const trimmedRight = rawLine.replace(/\s+$/, "");
    const trimmed = trimmedRight.trim();

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({
        type: "heading",
        level,
        tokens: tokenizeInlineMarkdown(headingMatch[2].trim()),
      });
      continue;
    }

    const bulletMatch = trimmedRight.match(/^(\s*)\\?[-*]\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      const indent = bulletMatch[1].length >= 2 ? 1 : 0;
      if (activeList && activeList.ordered) {
        flushList();
      }
      if (!activeList) {
        activeList = { ordered: false, items: [] };
      }
      activeList.items.push({
        indent,
        tokens: tokenizeInlineMarkdown(bulletMatch[2].trim()),
      });
      continue;
    }

    const orderedMatch = trimmedRight.match(/^(\s*)\d+\.\s+(.+)$/);
    if (orderedMatch) {
      flushParagraph();
      const indent = orderedMatch[1].length >= 2 ? 1 : 0;
      if (activeList && !activeList.ordered) {
        flushList();
      }
      if (!activeList) {
        activeList = { ordered: true, items: [] };
      }
      activeList.items.push({
        indent,
        tokens: tokenizeInlineMarkdown(orderedMatch[2].trim()),
      });
      continue;
    }

    flushList();
    paragraphBuffer.push(trimmed);
  }

  flushParagraph();
  flushList();

  return blocks;
}
