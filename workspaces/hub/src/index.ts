import './leyyo/guard.ts';
import { testResets } from '@leyyo/core';
import { hubAreas } from './hub-areas.ts';

export { ConfigArea, type ConfigChangesTarget } from './config/config-area.ts';
export { HubConfigConfig } from './config/hub-config.config.ts';
export { HubErrorsConfig } from './config/hub-errors.config.ts';
export {
  ErrorReportsArea,
  type ErrorReportRules,
  type ErrorReportRulesTarget,
} from './error-reports/error-reports-area.ts';
export { HubErrorReportsConfig } from './config/hub-error-reports.config.ts';
export { errorHub, type ErrorHub, type ErrorRaised, type ErrorWatch } from './errors/error-hub.ts';
export { HubLoggerConfig } from './config/hub-logger.config.ts';
export { LoggerArea, type CallLevelData, type LoggerLevelsTarget } from './logger/logger-area.ts';
export { HubMessagingConfig } from './config/hub-messaging.config.ts';
export { HubServiceConfig } from './config/hub-service.config.ts';
export { ServiceArea } from './service/service-area.ts';
export { MessagingArea } from './messaging/messaging-area.ts';
export { hubAreas, type HubAreas } from './hub-areas.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.hub.areas', () => {
  hubAreas.$testReset();
});
