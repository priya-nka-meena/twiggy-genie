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

describe('customer-facing tool results', () => {
  it('renders restaurant cards without tool names or raw JSON', () => {
    const html = renderToStaticMarkup(
      createElement(ToolResultView, {
        result: {
          name: 'search_restaurants',
          response: {
            restaurants: [
              {
                id: 'R001',
                name: 'Dosa House',
                city: 'Bengaluru',
                cuisine: 'South Indian',
                rating: 4.2,
                is_currently_open: true,
                eta_minutes: 25,
                distance_km: 2.1
              }
            ],
            location: { city: 'Bengaluru' }
          }
        }
      })
    );

    expect(html).toContain('Dosa House');
    expect(html).toContain('Bengaluru');
    expect(html).not.toContain('search restaurants');
    expect(html).not.toContain('View raw result');
    expect(html).not.toContain('{');
  });

  it('shows a friendly empty state when restaurant search finds nothing', () => {
    const html = renderToStaticMarkup(
      createElement(ToolResultView, {
        result: {
          name: 'search_restaurants',
          response: { restaurants: [], location: { city: 'Bengaluru' } }
        }
      })
    );

    expect(html).toContain('No matching restaurants found in Bengaluru');
    expect(html).toContain('Try a different city, cuisine, or fewer filters.');
  });

  it('hides internal duplicate tool rejections', () => {
    const html = renderToStaticMarkup(
      createElement(ToolResultView, {
        result: {
          name: 'search_restaurants',
          response: {
            error: 'DUPLICATE_TOOL_CALL',
            message: "Tool 'search_restaurants' was already called with these arguments"
          }
        }
      })
    );

    expect(html).not.toContain('search_restaurants');
    expect(html).not.toContain('DUPLICATE_TOOL_CALL');
  });

  it('turns tool errors into understandable recovery messages', () => {
    const html = renderToStaticMarkup(
      createElement(ToolResultView, {
        result: {
          name: 'view_cart',
          response: { error: 'TOOL_ERROR', message: 'EMPTY_CART: Cart is empty' }
        }
      })
    );

    expect(html).toContain('Your cart is empty');
    expect(html).toContain('Add a dish or ask me to find restaurants first.');
    expect(html).not.toContain('EMPTY_CART');
  });

  it('hides tool call chips and dedupes repeated tool results in chat', () => {
    const restaurant = {
      id: 'R001',
      name: 'Dosa House',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      rating: 4.2,
      is_currently_open: true,
      eta_minutes: 25,
      distance_km: 2.1
    };
    const html = renderChat([
      {
        id: 'a1',
        role: 'assistant',
        text: 'Here are options.',
        toolCalls: [
          { name: 'search_restaurants', status: 'ok' },
          { name: 'search_restaurants', status: 'ok' }
        ],
        toolResults: [
          { name: 'search_restaurants', response: { restaurants: [restaurant], location: { city: 'Bengaluru' } } },
          { name: 'search_restaurants', response: { restaurants: [restaurant], location: { city: 'Bengaluru' } } }
        ]
      }
    ]);

    expect(html).toContain('Here are options.');
    expect(html).toContain('Dosa House');
    expect(html).not.toContain('search restaurants');
    expect(html).not.toContain('done');
    expect(html.match(/Dosa House/g)?.length).toBe(1);
  });

  it('shows one empty-search state for four identical empty results', () => {
    const emptyResponse = { restaurants: [], location: { city: 'Delhi' } };
    const html = renderChat([
      { id: 'a1', role: 'assistant', text: '', toolCalls: [], toolResults: [{ name: 'search_restaurants', response: emptyResponse }] },
      { id: 'a2', role: 'assistant', text: '', toolCalls: [], toolResults: [{ name: 'search_restaurants', response: emptyResponse }] },
      { id: 'a3', role: 'assistant', text: '', toolCalls: [], toolResults: [{ name: 'search_restaurants', response: emptyResponse }] },
      { id: 'a4', role: 'assistant', text: '', toolCalls: [], toolResults: [{ name: 'search_restaurants', response: emptyResponse }] },
      { id: 'a5', role: 'assistant', text: 'I couldn’t find paneer tikka in Delhi.', toolCalls: [], toolResults: [] }
    ]);

    expect(html.match(/No matching restaurants found in Delhi/g)?.length).toBe(1);
    expect(html).toContain('I couldn’t find paneer tikka in Delhi.');
  });
});
