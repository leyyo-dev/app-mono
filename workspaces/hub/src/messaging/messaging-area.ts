import {
  config,
  hub,
  logger,
  messagingCommandTool,
  systemInfo,
  type MessagingReaderCommand,
} from '@leyyo/core';
import { hubData } from '../hub-data.ts';
import { HubMessagingConfig } from '../config/hub-messaging.config.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('MessagingArea'));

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
          request: () => hubData.request({ pod: systemInfo.instance }),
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
    const value = hubData.recordOf(data);
    const fields = ['service', 'pod', 'source', 'target', 'group', 'reason', 'by'];
    return value !== undefined && hubData.hasTexts(value, fields) ? value : undefined;
  }
}
