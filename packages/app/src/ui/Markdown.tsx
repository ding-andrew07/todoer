import { memo } from 'react';
import type { ReactNode } from 'react';
import { parseInline } from './markdown-inline.ts';
import type { Inline } from './markdown-inline.ts';
import css from './Markdown.module.css';

/** Bold, italic, struck out, code and links, as React elements. Links open outside the app. */
export const InlineMarkdown = memo(function InlineMarkdown({ text }: { text: string }): ReactNode {
  return render(parseInline(text));
});

function render(nodes: Inline[]): ReactNode {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'text': return node.text;
      case 'code': return <code key={i} className={css.code}>{node.text}</code>;
      case 'strong': return <strong key={i}>{render(node.children)}</strong>;
      case 'em': return <em key={i}>{render(node.children)}</em>;
      case 'del': return <del key={i}>{render(node.children)}</del>;
      case 'link':
        return (
          <a
            key={i} href={node.href} className={css.link} target="_blank" rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
          >
            {render(node.children)}
          </a>
        );
    }
  });
}
