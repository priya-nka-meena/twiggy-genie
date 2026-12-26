import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { UiMessage } from '../lib/chat';
import { ChatArea } from './ChatArea';
import { ToolResultView } from './ToolResultView';

function message(id: string, role: 'user' | 'assistant', text: string): UiMessage {
  return { id, role, text, toolCalls: [], toolResults: [] };
}

function renderChat(messages: UiMessage[]): string {
  return renderToStaticMarkup(
    createElement(ChatArea, {
      title: 'Chat',
      messages,
      messagesLoading: false,
      messagesError: null,
      onRetryLoad: () => {},
      input: '',
      onInputChange: () => {},
      onSend: () => {},
      onExample: () => {},
      onApproveOrder: async () => {},
      sending: false,
      sendError: null,
      onOpenSidebar: () => {}
    })
  );
}

describe('ChatArea markdown rendering', () => {
  it('renders assistant bold, inline code, lists, links, and line breaks', () => {
    const html = renderChat([
      message(
        'a1',
        'assistant',
        '**Bold** and `code`\n\n1. First\n2. Second\n\n[Example](https://example.com)\n\nLine one\nLine two'
      )
    ]);

    expect(html).toContain('<strong');
    expect(html).toContain('>Bold</strong>');
    expect(html).toContain('<code');
    expect(html).toContain('>code</code>');
    expect(html).toContain('<ol');
    expect(html).toContain('<li');
    expect(html).toContain('<a href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain('<br');
  });

  it('keeps user markdown-looking text literal', () => {
    const html = renderChat([
      message('u1', 'user', '**Bold** `code` [Example](https://example.com)')
    ]);

    expect(html).toContain('**Bold**');
    expect(html).toContain('`code`');
    expect(html).toContain('[Example](https://example.com)');
    expect(html).not.toContain('<strong>');
    expect(html).not.toContain('<code>');
    expect(html).not.toContain('<a href=');
  });

  it('preserves unicode characters in assistant messages', () => {
    const html = renderChat([message('a2', 'assistant', 'Price ₹400 • café …')]);

    expect(html).toContain('₹400');
    expect(html).toContain('•');
    expect(html).toContain('…');
  });

  it('decodes HTML entities produced in assistant text', () => {
    const html = renderChat([message('a3', 'assistant', 'Preview tota&#x6C;₹172.30')]);

    expect(html).toContain('Preview total');
    expect(html).not.toContain('&#x6C;');
  });
});

describe('ToolResultView checkout preview', () => {
  it('renders the preview total label and rupee amount correctly', () => {
    const html = renderToStaticMarkup(
      createElement(ToolResultView, {
        result: {
          name: 'preview_order',
          response: {
            preview: {
              id: 'preview-1',
              total_inr: 172.3,
              items: [],
              restaurant: null,
              expires_at: null,
              high_value_acknowledgement_required: false
            }
          }
        }
      })
    );

    expect(html).toContain('Preview total');
    expect(html).toContain('₹172.30');
    expect(html).not.toContain('&#x');
  });
});
