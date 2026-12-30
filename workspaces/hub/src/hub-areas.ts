import { hub } from '@leyyo/core';
import { ConfigArea, type ConfigChangesTarget } from './config/config-area.ts';
import { errorsArea } from './errors/error-hub.ts';
import {
  ErrorReportsArea,
  type ErrorReportRulesTarget,
} from './error-reports/error-reports-area.ts';
import { LoggerArea, type LoggerLevelsTarget } from './logger/logger-area.ts';
import { MessagingArea } from './messaging/messaging-area.ts';
import { ServiceArea } from './service/service-area.ts';

/**
 * The areas of the hub this package brings, registered by the application at startup, each
 * once: only the areas it calls join the hub.
 */
export interface HubAreas {
  /**
   * Registers the errors area: the central application names the errors it watches, the service
   * tells of each one it creates (`errorHub`).
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  errors(): void;
  /**
   * Registers the logger area: it declares the loggers and feeds the levels the central
   * application sets into `target`, the OTA layer of a levels package (`logLevels` of
   * `@leyyo/log-levels`).
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  logger(target: LoggerLevelsTarget): void;
  /**
   * Registers the config area: it declares the schemas of the service and feeds the values the
   * central application changes into `configTarget` (`configChanges` of `@leyyo/app-config`) and
   * `settingsTarget` (`settingsChanges`), when given.
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  config(configTarget: ConfigChangesTarget, settingsTarget?: ConfigChangesTarget): void;
  /**
   * Registers the reader commands of the messaging areas: for every area its base registered on
   * `messagingCommandTool` (broker, queue, pubsub, mqtt), pauses and resumes its readers when
   * `HUB_MESSAGING_COMMANDS` lists it.
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  messaging(): void;
  /**
   * Registers the error reports area: it feeds the rules the central application sets (which
   * errors, beside the mandatory ones, go to the error tracker) into `target` (`errorReports` of
   * `@leyyo/error`).
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  errorReports(target: ErrorReportRulesTarget): void;
  /**
   * Registers the service area: the service says who it is (`service.declared`: its application,
   * component, environment, instance and version), at start and again within every
   * `HUB_SERVICE_INTERVAL_MS`. It needs `HUB_SERVICE_APPLICATION`, `HUB_SERVICE_COMPONENT` and
   * `HUB_SERVICE_ENVIRONMENT`; without them it warns and announces nothing.
   * @throws {DeveloperError} `leyyo.core.hub.area-taken` when another package has the area.
   */
  service(): void;
  /** Forgets the versions the areas applied and what they planned; the areas stay registered. Only for tests. */
  $testReset(): void;
}

class HubAreasImpl implements HubAreas {
  private _isErrors = false;
  private _logger: LoggerArea | undefined;
  private _config: ConfigArea | undefined;
  private _isMessaging = false;
  private _errorReports: ErrorReportsArea | undefined;
  private _service: ServiceArea | undefined;

  errors(): void {
    if (!this._isErrors) {
      hub.area(errorsArea);
      this._isErrors = true;
    }
  }

  logger(target: LoggerLevelsTarget): void {
    if (this._logger === undefined) {
      this._logger = new LoggerArea(target);
      hub.area(this._logger.area());
    }
  }

  config(configTarget: ConfigChangesTarget, settingsTarget?: ConfigChangesTarget): void {
    if (this._config === undefined) {
      this._config = new ConfigArea(configTarget, settingsTarget);
      hub.area(this._config.area());
    }
  }

  messaging(): void {
    if (!this._isMessaging) {
      new MessagingArea().join();
      this._isMessaging = true;
    }
  }

  errorReports(target: ErrorReportRulesTarget): void {
    if (this._errorReports === undefined) {
      this._errorReports = new ErrorReportsArea(target);
      hub.area(this._errorReports.area());
    }
  }

  service(): void {
    if (this._service === undefined) {
      this._service = new ServiceArea();
      hub.area(this._service.area());
    }
  }

  $testReset(): void {
    this._service?.$testReset();
    this._errorReports?.$testReset();
    this._logger?.$testReset();
    this._config?.$testReset();
  }
}

/** The hub areas of this package. */
export const hubAreas: HubAreas = new HubAreasImpl();
