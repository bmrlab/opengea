import React from "react";

/**
 * Lightweight, XSS-safe Markdown renderer for live streaming assistant responses.
 * Renders headings, paragraphs, bold/italic/code, links, lists, blockquotes,
 * fenced code blocks, and GFM tables without using dangerouslySetInnerHTML.
 */

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={key} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="md-link"
        >
          {match[2]}
        </a>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/u.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

export function MarkdownContent({ content }: { content: string }) {
  const lines = content.replace(/\r\n/gu, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Fenced code block
    if (line.trimStart().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith("```")) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`b-${blockIdx++}`} className="md-code-block" data-lang={lang}>
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Blank line
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/u);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!;
      const key = `b-${blockIdx++}`;
      const rendered = renderInline(text, key);
      if (level === 1) blocks.push(<h1 key={key} className="md-h1">{rendered}</h1>);
      else if (level === 2) blocks.push(<h2 key={key} className="md-h2">{rendered}</h2>);
      else if (level === 3) blocks.push(<h3 key={key} className="md-h3">{rendered}</h3>);
      else blocks.push(<h4 key={key} className="md-h4">{rendered}</h4>);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/u.test(line)) {
      blocks.push(<hr key={`b-${blockIdx++}`} className="md-hr" />);
      i += 1;
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={`${key}-h-${ci}`}>{renderInline(h, `${key}-h-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={`${key}-r-${ri}`}>
                  {headers.map((_, ci) => (
                    <td key={`${key}-r-${ri}-c-${ci}`}>
                      {renderInline(row[ci] ?? "", `${key}-r-${ri}-c-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith(">")) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/u, ""));
        i += 1;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <blockquote key={key} className="md-blockquote">
          {renderInline(quoteLines.join(" "), key)}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/u.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/u.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/u, ""));
        i += 1;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <ul key={key} className="md-list">
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>{renderInline(item, `${key}-li-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/u.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/u.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/u, ""));
        i += 1;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <ol key={key} className="md-list md-ol">
          {items.map((item, idx) => (
            <li key={`${key}-oli-${idx}`}>{renderInline(item, `${key}-oli-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !lines[i]!.trimStart().startsWith("```") &&
      !/^#{1,4}\s+/u.test(lines[i]!) &&
      !/^\s*[-*•]\s+/u.test(lines[i]!) &&
      !/^\s*\d+\.\s+/u.test(lines[i]!) &&
      !lines[i]!.trimStart().startsWith(">")
    ) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    const key = `b-${blockIdx++}`;
    blocks.push(
      <p key={key} className="md-p">
        {renderInline(paraLines.join("\n"), key)}
      </p>,
    );
  }

  return <div className="md-body">{blocks}</div>;
}
