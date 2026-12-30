import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../event-bus/index.js';

function makeMessageEvent(text: string) {
  return {
    eventId: 'evt_bus_001',
    type: 'channel.message.received',
    source: 'example.channel-stdio',
    timestamp: '2026-12-29T19:55:00+08:00',
    correlationId: 'conv_local',
    payload: {
      channelId: 'example.channel-stdio',
      conversationId: 'local',
      sender: { id: 'u1', displayName: 'User', isSelf: false },
      parts: [{ kind: 'text', text }],
      replyTo: null,
      platformMeta: {},
    },
  };
}

describe('EventBus', () => {
  it('delivers in descending priority order and passes to default consumer when not handled', async () => {
    const bus = new EventBus();
    const order: string[] = [];

    bus.subscribe('channel.message.received', () => { order.push('default-brain'); }, {
      priority: 0,
      isDefault: true,
      id: 'brain',
    });
    bus.subscribe('channel.message.received', () => { order.push('mid-observer'); }, {
      priority: 50,
      id: 'observer',
    });
    bus.subscribe('channel.*', () => { order.push('high-interceptor'); }, {
      priority: 100,
      id: 'interceptor',
    });

    const res = await bus.publish(makeMessageEvent('hello'));
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.handled, false);
      assert.equal(res.deliveredCount, 3);
      assert.equal(res.skippedDefaultCount, 0);
    }
    assert.deepEqual(order, ['high-interceptor', 'mid-observer', 'default-brain']);
  });

  it('blocks subsequent default consumers when an interceptor returns { handled: true }', async () => {
    const bus = new EventBus();
    const calls: string[] = [];

    bus.subscribe(
      'channel.message.received',
      () => {
        calls.push('command-plugin');
        return { handled: true };
      },
      { priority: 100, id: 'cmd' },
    );
    bus.subscribe(
      'channel.message.received',
      () => {
        calls.push('audit-observer');
      },
      { priority: 10, isDefault: false, id: 'audit' },
    );
    bus.subscribe(
      'channel.message.received',
      () => {
        calls.push('default-brain');
      },
      { priority: 0, isDefault: true, id: 'brain' },
    );

    const res = await bus.publish(makeMessageEvent('/help'));
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.handled, true);
      assert.equal(res.deliveredCount, 2);
      assert.equal(res.skippedDefaultCount, 1);
    }
    assert.deepEqual(calls, ['command-plugin', 'audit-observer']);
  });

  it('rejects invalid event envelopes without throwing', async () => {
    const bus = new EventBus();
    const res = await bus.publish({ type: 'bad', payload: {} });
    assert.equal(res.ok, false);
  });
});
