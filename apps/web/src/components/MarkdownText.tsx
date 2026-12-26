'use client';

import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';

function Paragraph({ children }: { children?: ReactNode }) {
  return <p className="my-2 first:mt-0 last:mb-0">{children}</p>;
}

function UnorderedList({ children }: { children?: ReactNode }) {
  return <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>;
}

function OrderedList({ children }: { children?: ReactNode }) {
  return <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>;
}

function ListItem({ children }: { children?: ReactNode }) {
  return <li className="pl-1">{children}</li>;
}

function Anchor({ href, children }: { href?: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-orange-600 underline decoration-orange-300 underline-offset-2 hover:text-orange-700 dark:text-orange-300 dark:hover:text-orange-200"
    >
      {children}
    </a>
  );
}

function InlineCode({ children, className }: { children?: ReactNode; className?: string }) {
  const isBlock = typeof className === 'string' && className.startsWith('language-');
  if (isBlock) {
    return <code className={className}>{children}</code>;
  }
  return (
    <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[0.85em] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
      {children}
    </code>
  );
}

function Pre({ children }: { children?: ReactNode }) {
  return (
    <pre className="my-2 overflow-x-auto rounded-xl bg-zinc-950 p-3 text-xs leading-5 text-zinc-100 dark:bg-zinc-900">
      {children}
    </pre>
  );
}

function Strong({ children }: { children?: ReactNode }) {
  return <strong className="font-semibold text-inherit">{children}</strong>;
}

function Emphasis({ children }: { children?: ReactNode }) {
  return <em className="italic">{children}</em>;
}

function Blockquote({ children }: { children?: ReactNode }) {
  return (
    <blockquote className="my-2 border-l-2 border-zinc-300 pl-3 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300">
      {children}
    </blockquote>
  );
}

function ThematicBreak() {
  return <hr className="my-3 border-zinc-200 dark:border-zinc-800" />;
}

const components = {
  p: Paragraph,
  ul: UnorderedList,
  ol: OrderedList,
  li: ListItem,
  a: Anchor,
  code: InlineCode,
  pre: Pre,
  strong: Strong,
  em: Emphasis,
  blockquote: Blockquote,
  hr: ThematicBreak
};

export function MarkdownText({ text }: { text: string }) {
  return (
    <div className="break-words">
      <ReactMarkdown remarkPlugins={[remarkBreaks]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
