import React from 'react';

interface MarkdownProps {
  text: string;
}

export const MarkdownRenderer: React.FC<MarkdownProps> = ({ text }) => {
  if (!text) return null;

  // Helper to format inline elements (bold, code, escaping)
  const formatInline = (str: string) => {
    let html = str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Bold: **text**
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

    // Inline Code: `code`
    html = html.replace(/`(.*?)`/g, '<code class="bg-neutral-950 px-1.5 py-0.5 rounded font-mono text-[10px] text-mint">$1</code>');

    // Escaped underscores: \_ -> _
    html = html.replace(/\\_/g, '_');

    return <span dangerouslySetInnerHTML={{ __html: html }} />;
  };

  const lines = text.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let tableRows: string[][] = [];
  let inTable = false;

  const flushList = (key: string) => {
    if (listItems.length > 0) {
      elements.push(
        <ul key={`ul-${key}`} className="list-disc pl-5 mb-3 space-y-1 text-neutral-300">
          {listItems}
        </ul>
      );
      listItems = [];
    }
  };

  const flushTable = (key: string) => {
    if (tableRows.length > 0) {
      let headers: string[] = [];
      let rows: string[][] = [];

      if (tableRows.length >= 1) {
        headers = tableRows[0];
      }
      
      let startRowIdx = 1;
      if (tableRows.length > 1) {
        const secondRow = tableRows[1];
        const isSeparator = secondRow.every(cell => cell.trim().startsWith(':') || cell.trim().startsWith('-') || cell.trim() === '');
        if (isSeparator) {
          startRowIdx = 2;
        } else {
          headers = [];
          startRowIdx = 0;
        }
      }

      rows = tableRows.slice(startRowIdx);

      elements.push(
        <div key={`table-container-${key}`} className="my-3 overflow-x-auto rounded-xl">
          <table className="min-w-full divide-y divide-neutral-800 bg-neutral-950/40 text-left text-xs font-mono">
            {headers.length > 0 && (
              <thead className="bg-neutral-900/60 text-mint font-semibold uppercase tracking-wider">
                <tr>
                  {headers.map((h, i) => (
                    <th key={i} className="px-4 py-2.5 font-bold">{formatInline(h)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-neutral-900/60">
              {rows.map((row, ri) => (
                <tr key={ri} className="hover:bg-neutral-900/30 transition-colors">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-4 py-2 text-neutral-300">{formatInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      tableRows = [];
      inTable = false;
    }
  };

  lines.forEach((line, index) => {
    const trimmed = line.trim();

    // 1. Handle tables
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushList(`table-pre-${index}`);
      inTable = true;
      const cells = line.split('|').map(c => c.trim());
      if (cells[0] === '') cells.shift();
      if (cells[cells.length - 1] === '') cells.pop();
      tableRows.push(cells);
      return;
    } else if (inTable) {
      flushTable(`table-end-${index}`);
    }

    // 2. Handle headers
    if (trimmed.startsWith('#')) {
      flushList(`h-pre-${index}`);
      const match = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (match) {
        const level = match[1].length;
        const title = match[2];
        const headerClasses = 
          level === 1 ? 'text-base font-bold mt-4 mb-2 text-white' :
          level === 2 ? 'text-sm font-bold mt-3 mb-2 text-white' :
          'text-xs font-semibold mt-2 mb-1.5 text-mint';
        
        const Tag = `h${level}` as any;
        elements.push(<Tag key={index} className={headerClasses}>{formatInline(title)}</Tag>);
        return;
      }
    }

    // 3. Handle list items
    if (trimmed.startsWith('* ') || trimmed.startsWith('- ')) {
      const itemText = trimmed.substring(2);
      listItems.push(
        <li key={`li-${index}`} className="text-xs text-neutral-300 ml-1">
          {formatInline(itemText)}
        </li>
      );
      return;
    } else {
      flushList(`list-end-${index}`);
    }

    // 4. Empty line
    if (trimmed === '') {
      return;
    }

    // 5. Plain paragraphs
    elements.push(
      <p key={index} className="text-xs text-neutral-200 mb-2 leading-relaxed">
        {formatInline(line)}
      </p>
    );
  });

  // Flush remaining
  flushList('final');
  flushTable('final');

  return <div className="space-y-1">{elements}</div>;
};
