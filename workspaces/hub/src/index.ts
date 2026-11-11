import './guard.ts';
import { testResets } from '@leyyo/core';
import { hubAreas } from './hub-areas.ts';

export { ConfigArea, type ConfigChangesTarget } from './config/config-area.ts';
export { HubConfigConfig } from './config/config.ts';
export { HubErrorsConfig } from './errors/config.ts';
export { errorHub, type ErrorHub, type ErrorRaised, type ErrorWatch } from './errors/error-hub.ts';
export { HubLoggerConfig } from './logger/config.ts';
export { LoggerArea, type LoggerLevelsTarget } from './logger/logger-area.ts';
export { HubMessagingConfig } from './messaging/config.ts';
export { MessagingArea } from './messaging/messaging-area.ts';
export { hubAreas, type HubAreas } from './hub-areas.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.hub.areas', () => {
  hubAreas.$testReset();
});
