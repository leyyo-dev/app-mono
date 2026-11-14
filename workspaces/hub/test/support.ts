// What the tests of the hub areas share. Only test files import this file.
import { Container, Lifecycle, Registry, type ConfigSource, type HookTransport } from '@leyyo/core';

/** A config source of `values`. */
export const source = (values: Record<string, string>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

/** A lifecycle without classes of its own: it starts and stops the hub and its areas. */
export const lifecycleOf = (): Lifecycle =>
  new Lifecycle({ container: new Container({ classes: [] }), registry: new Registry() });

/**
 * A transport in memory: what was sent, what was asked (answered with `answer`; an `Error` is
 * thrown), and the channels listened to with their modes.
 */
export class FakeTransport implements HookTransport {
  readonly sent: { channel: string; data: object }[] = [];
  readonly asked: string[] = [];
  readonly handlers = new Map<string, (data: unknown) => Promise<void>>();
  readonly modes = new Map<string, string | undefined>();
  answer: unknown = undefined;

  send(channel: string, data: object): Promise<void> {
    this.sent.push({ channel, data });
    return Promise.resolve();
  }

  request<R>(channel: string): Promise<R> {
    this.asked.push(channel);
    return this.answer instanceof Error
      ? Promise.reject(this.answer)
      : Promise.resolve(this.answer as R);
  }

  consume(
    channel: string,
    handler: (data: unknown) => Promise<void>,
    options?: { mode?: 'shared' | 'broadcast' },
  ): Promise<() => Promise<void>> {
    this.handlers.set(channel, handler);
    this.modes.set(channel, options?.mode);
    return Promise.resolve(() => {
      this.handlers.delete(channel);
      return Promise.resolve();
    });
  }
}
