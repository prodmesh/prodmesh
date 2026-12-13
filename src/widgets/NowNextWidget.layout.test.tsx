/// <reference types="node" />
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NowNextWidget } from './NowNextWidget';
import { Widget } from '../components/Widget';
import { emitTopic } from '../test/fakeEventSource';
import { readFileSync } from 'node:fs';

const viewsCss = readFileSync('src/styles/views.css', 'utf8');
const showCss = readFileSync('src/styles/show.css', 'utf8');

const api = vi.hoisted(() => ({ getRoomService: vi.fn(), getRoomPlan: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()), ...api,
}));

let style: HTMLStyleElement;
beforeEach(() => {
  // Match the stylesheet entry point's order. jsdom can check the cascade,
  // but real browser checks are still needed for card geometry and clipping.
  style = document.createElement('style');
  style.textContent = viewsCss + '\n' + showCss;
  document.head.append(style);
});
afterEach(() => style.remove());

for (const surface of ['canvas', 'normal'] as const) {
  describe(`Now & Next title overflow on ${surface}`, () => {
    it.each([
      'Morning service welcome and community announcements for the entire congregation',
      'X'.repeat(160),
    ])('keeps both long titles on one truncated line: %s', async (title) => {
      const next = `${title} next`;
      const plan = {
        id: 'plan-65', serviceTypeId: 'st', times: [{ id: 'svc-65', type: 'service' }],
        items: [
          { id: 'i1', sequence: 1, title, type: 'item' },
          { id: 'i2', sequence: 2, title: next, type: 'item' },
        ],
      };
      api.getRoomService.mockResolvedValue({ configured: true, live: true, plans: [plan] });
      api.getRoomPlan.mockResolvedValue({ live: true, plan });
      const widget = <NowNextWidget roomId="test-room" config={{}} />;
      render(surface === 'canvas'
        ? <div className="viewcell"><div className="viewcell__body">{widget}</div></div>
        : <Widget title="Now & Next">{widget}</Widget>);
      await emitTopic({ 'room:test-room:show': {
        active: true, roomId: 'test-room', planId: 'plan-65', timeId: 'svc-65',
        current: { itemId: 'i1', itemIndex: 0, slideIndex: 6, slideCount: 33 },
      } });
      for (const text of [title, next]) {
        // Keep the full source title in the DOM; truncation is presentation only.
        const computed = getComputedStyle(await screen.findByText(text));
        expect(computed.whiteSpace).toBe('nowrap');
        expect(computed.overflow).toBe('hidden');
        expect(computed.textOverflow).toBe('ellipsis');
      }
      expect(await screen.findByText('7/33')).toBeInTheDocument();
    });
  });
}
