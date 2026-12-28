import './leyyo/guard.ts';

export {
  defineLocalEvent,
  LOCAL_EVENT_TIMEOUT_MS,
  localEvents,
  OnLocalEvent,
  type EmitOptions,
  type LocalEvent,
  type LocalEvents,
  type LocalListener,
} from './local-events.ts';
export { LocalEventTimeoutError } from './local-event-timeout.error.ts';
