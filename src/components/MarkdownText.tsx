import React from 'react';
import { detectTextDirection } from '../../shared/learnerLogic';

function renderInline(line: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(line.slice(lastIndex, match.index));
    }
    const part = match[0];
    if (part.startsWith('**') && part.endsWith('**')) {
      tokens.push(
        <strong key={`b_${key++}`} className="font-semibold text-neutral-900 dark:text-neutral-100">
          {renderInline(part.slice(2, -2))}
        </strong>,
      );
    } else if (part.startsWith('`') && part.endsWith('`')) {
      tokens.push(
        <code
          key={`c_${key++}`}
          dir="ltr"
          className="[unicode-bidi:isolate] font-mono text-[0.86em] px-1 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200"
        >
          {part.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < line.length) {
    tokens.push(line.slice(lastIndex));
  }
  return tokens;
}

/**
 * Safe React-based markdown renderer (zero raw HTML injection).
 * Aligns the entire block, including bullet markers and ordered-list numbers,
 * according to the message's dominant language (RTL vs LTR).
 */
export const MarkdownText: React.FC<{ content: string; className?: string }> = ({
  content,
  className = '',
}) => {
  const docDir = detectTextDirection(content);
  const lines = content.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={`code_${i}`}
          dir="ltr"
          className="my-3 p-3 rounded-lg bg-neutral-900 text-neutral-100 font-mono text-xs overflow-x-auto leading-relaxed text-left"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'text-base font-semibold text-neutral-900 dark:text-neutral-100 mt-4 mb-1.5'
          : level === 2
            ? 'text-sm font-semibold text-neutral-900 dark:text-neutral-100 mt-3.5 mb-1'
            : 'text-sm font-medium text-neutral-800 dark:text-neutral-200 mt-2.5 mb-1';
      blocks.push(
        <h4 key={`h_${i}`} className={cls}>
          {renderInline(headingMatch[2])}
        </h4>,
      );
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul_${i}`} dir={docDir} className="my-2 ps-5 list-disc space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol_${i}`} dir={docDir} className="my-2 ps-5 list-decimal space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    blocks.push(
      <p key={`p_${i}`} className="my-1.5">
        {renderInline(line)}
      </p>,
    );
    i += 1;
  }

  return (
    <div
      dir={docDir}
      className={`text-neutral-800 dark:text-neutral-200 ${docDir === 'rtl' ? 'text-right' : 'text-left'} ${className}`}
    >
      {blocks}
    </div>
  );
};
