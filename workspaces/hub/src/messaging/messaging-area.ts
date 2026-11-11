import {
  config,
  hub,
  logger,
  messagingCommandTool,
  systemInfo,
  type MessagingReaderCommand,
} from '@leyyo/core';
import { HubMessagingConfig } from './config.ts';

/**
 * The reader commands of the hub for the messaging areas (`docs/hooks.md` of leyyo/common-mono,
 * section 7.4): for every area its base registered on `messagingCommandTool`, it listens to
 * `{area}.pause-reader` and `{area}.resume-reader` (every pod) and takes at start
 * `{area}.paused-readers`, the pauses that hold for the service, when `HUB_MESSAGING_COMMANDS`
 * lists the area.
 */
export class MessagingArea {
  /** Joins the hub for every messaging area registered so far and for each one registered later. */
  join(): void {
    const log = logger.named('leyyo.hub.MessagingArea');
    const tool = messagingCommandTool.$leyyo;
    tool.onRegister((area) => {
      const isOn = (): boolean => config.get(HubMessagingConfig).commands.includes(area);
      const apply = async (kind: 'pause' | 'resume', data: unknown): Promise<void> => {
        const command = this._commandOf(data);
        if (command === undefined) {
          log.warn('a reader command of the hub with a wrong shape is skipped', { area });
          return;
        }
        await (kind === 'pause' ? tool.pause(area, command) : tool.resume(area, command));
      };
      hub.area({
        name: `${area}-commands`,
        channels: [
          {
            channel: `${area}.pause-reader`,
            mode: 'broadcast',
            isOn,
            apply: (data) => apply('pause', data),
          },
          {
            channel: `${area}.resume-reader`,
            mode: 'broadcast',
            isOn,
            apply: (data) => apply('resume', data),
          },
        ],
        resync: {
          channel: `${area}.paused-readers`,
          isOn,
          request: () => ({
            ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
            pod: systemInfo.hostname,
          }),
          apply: async (answer) => {
            const readers = (answer as { readers?: unknown } | undefined)?.readers;
            if (Array.isArray(readers)) {
              for (const reader of readers) {
                await apply('pause', reader);
              }
            }
          },
        },
      });
    });
  }

  /** The command, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _commandOf(data: unknown): MessagingReaderCommand | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const value = data as Readonly<Record<string, unknown>>;
    const fields = ['service', 'pod', 'source', 'target', 'group', 'reason', 'by'];
    return fields.every((f) => value[f] === undefined || typeof value[f] === 'string')
      ? value
      : undefined;
  }
}
