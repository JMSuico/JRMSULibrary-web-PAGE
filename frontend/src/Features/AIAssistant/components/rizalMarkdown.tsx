import React from 'react';

export type MarkdownBlock =
  | { kind: 'code'; lineIndex: number; content: string; isLastLine: boolean; isClosed: boolean }
  | { kind: 'spacer'; lineIndex: number; content: ''; isLastLine: boolean }
  | { kind: 'hr'; lineIndex: number; content: string; isLastLine: boolean }
  | { kind: 'heading'; lineIndex: number; level: number; content: string; isLastLine: boolean }
  | { kind: 'quote'; lineIndex: number; content: string; isLastLine: boolean }
  | { kind: 'bullet'; lineIndex: number; content: string; isLastLine: boolean }
  | { kind: 'ordered'; lineIndex: number; index: string; content: string; isLastLine: boolean }
  | { kind: 'text'; lineIndex: number; content: string; isLastLine: boolean };

/**
 * Pure parser that splits markdown message text into structured blocks
 * (code fences, spacers, horizontal rules, headings, blockquotes, lists, text).
 */
export const parseMarkdownBlocks = (text: string): MarkdownBlock[] => {
  if (!text) return [];

  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  const blocks: MarkdownBlock[] = [];
  let inCodeBlock = false;
  let codeBuffer: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const isLastLine = i === lines.length - 1;

    // Code block fences (```)
    if (rawLine.trim().startsWith('```')) {
      if (inCodeBlock) {
        blocks.push({
          kind: 'code',
          lineIndex: i,
          content: codeBuffer.join('\n'),
          isLastLine,
          isClosed: true,
        });
        codeBuffer = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        codeBuffer = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeBuffer.push(rawLine);
      if (isLastLine) {
        blocks.push({
          kind: 'code',
          lineIndex: i,
          content: codeBuffer.join('\n'),
          isLastLine: true,
          isClosed: false,
        });
      }
      continue;
    }

    // Empty line spacer
    if (rawLine.trim() === '') {
      blocks.push({
        kind: 'spacer',
        lineIndex: i,
        content: '',
        isLastLine,
      });
      continue;
    }

    // Horizontal divider
    if (/^(\-{3,}|\*{3,}|_{3,})$/.test(rawLine.trim())) {
      blocks.push({
        kind: 'hr',
        lineIndex: i,
        content: rawLine.trim(),
        isLastLine,
      });
      continue;
    }

    // Header (# Header)
    const headingMatch = rawLine.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        lineIndex: i,
        level: headingMatch[1].length,
        content: headingMatch[2],
        isLastLine,
      });
      continue;
    }

    // Blockquote (> Quote)
    const quoteMatch = rawLine.match(/^>\s*(.+)$/);
    if (quoteMatch) {
      blocks.push({
        kind: 'quote',
        lineIndex: i,
        content: quoteMatch[1],
        isLastLine,
      });
      continue;
    }

    // Bullet List Item (- Item, * Item, • Item)
    const bulletMatch = rawLine.match(/^[-*•+]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        kind: 'bullet',
        lineIndex: i,
        content: bulletMatch[1],
        isLastLine,
      });
      continue;
    }

    // Ordered List Item (1. Item)
    const orderedMatch = rawLine.match(/^(\d+)[.)]\s+(.+)$/);
    if (orderedMatch) {
      blocks.push({
        kind: 'ordered',
        lineIndex: i,
        index: orderedMatch[1],
        content: orderedMatch[2],
        isLastLine,
      });
      continue;
    }

    // Standard text line
    blocks.push({
      kind: 'text',
      lineIndex: i,
      content: rawLine,
      isLastLine,
    });
  }

  return blocks;
};

/**
 * Renders inline markdown tokens (links, code, bold, italic, bare URLs, emails)
 * safely and cleanly into React nodes so raw markdown never breaks bubble display.
 */
export const renderInlineContent = (content: string): React.ReactNode => {
  if (!content) return null;

  // Regex matching markdown links, inline code, bold, URLs, emails, and italics
  const pattern = /(\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\))|(`([^`]+)`)|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(https?:\/\/[^\s<]+[^<.,:;"')\]\s])|([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})|(\*([^*]+)\*)|(\b_([^_]+)_\b)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(content)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(content.substring(lastIndex, match.index));
    }

    const key = `inline-${match.index}`;

    if (match[1]) {
      // Markdown link: [label](url)
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      // Inline code: `code`
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-black/5 font-mono text-xs text-inherit"
        >
          {match[5]}
        </code>
      );
    } else if (match[6] || match[8]) {
      // Bold: **text** or __text__
      nodes.push(
        <strong key={key} className="font-semibold text-inherit">
          {match[7] || match[9]}
        </strong>
      );
    } else if (match[10]) {
      // Bare URL
      nodes.push(
        <a
          key={key}
          href={match[10]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[10]}
        </a>
      );
    } else if (match[11]) {
      // Bare email
      nodes.push(
        <a
          key={key}
          href={`mailto:${match[11]}`}
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[11]}
        </a>
      );
    } else if (match[12] || match[14]) {
      // Italic: *text* or _text_
      nodes.push(
        <em key={key} className="italic text-inherit">
          {match[13] || match[15]}
        </em>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < content.length) {
    nodes.push(content.substring(lastIndex));
  }

  return nodes.length > 0 ? nodes : content;
};

/**
 * Parses message text into clean structured lines/blocks (headers, bullet points, numbered lists,
 * blockquotes, code fences, clean spacing) so raw markdown never breaks the bubble text.
 */
export const renderMessageContent = (
  text: string,
  _isUser: boolean,
  showCursor: boolean
): React.ReactNode => {
  if (!text) {
    return showCursor ? (
      <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
    ) : null;
  }

  const blocks = parseMarkdownBlocks(text);
  const elements: React.ReactNode[] = [];

  for (const block of blocks) {
    switch (block.kind) {
      case 'code':
        elements.push(
          <pre
            key={`code-${block.lineIndex}`}
            className="my-1.5 p-2 rounded-lg bg-gray-900 text-gray-100 text-xs font-mono overflow-x-auto whitespace-pre"
          >
            <code>{block.content}</code>
            {!block.isClosed && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </pre>
        );
        break;

      case 'spacer':
        elements.push(<div key={`spacer-${block.lineIndex}`} className="h-1.5" />);
        if (block.isLastLine && showCursor) {
          elements.push(
            <span
              key={`cursor-${block.lineIndex}`}
              className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle"
            />
          );
        }
        break;

      case 'hr':
        elements.push(<hr key={`hr-${block.lineIndex}`} className="my-2 border-gray-200" />);
        break;

      case 'heading':
        elements.push(
          <div key={`heading-${block.lineIndex}`} className="font-bold text-inherit mt-1.5 mb-0.5 first:mt-0">
            {renderInlineContent(block.content)}
            {block.isLastLine && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </div>
        );
        break;

      case 'quote':
        elements.push(
          <div
            key={`quote-${block.lineIndex}`}
            className="border-l-2 border-navy-mid/40 pl-2 my-1 italic text-inherit opacity-90"
          >
            {renderInlineContent(block.content)}
            {block.isLastLine && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </div>
        );
        break;

      case 'bullet':
        elements.push(
          <div key={`bullet-${block.lineIndex}`} className="flex items-start gap-1.5 my-0.5 first:mt-0 last:mb-0">
            <span className="text-navy-mid font-bold select-none shrink-0 mt-0.5 leading-none">•</span>
            <div className="flex-1 min-w-0">
              {renderInlineContent(block.content)}
              {block.isLastLine && showCursor && (
                <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
              )}
            </div>
          </div>
        );
        break;

      case 'ordered':
        elements.push(
          <div key={`ordered-${block.lineIndex}`} className="flex items-start gap-1.5 my-0.5 first:mt-0 last:mb-0">
            <span className="text-navy-mid font-semibold text-xs select-none shrink-0 mt-0.5">
              {block.index}.
            </span>
            <div className="flex-1 min-w-0">
              {renderInlineContent(block.content)}
              {block.isLastLine && showCursor && (
                <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
              )}
            </div>
          </div>
        );
        break;

      case 'text':
        elements.push(
          <div key={`line-${block.lineIndex}`} className="leading-relaxed">
            {renderInlineContent(block.content)}
            {block.isLastLine && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </div>
        );
        break;
    }
  }

  return <>{elements}</>;
};
