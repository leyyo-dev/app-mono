import { hub } from '@leyyo/core';
import { errorsArea } from './errors/error-hub.ts';
import { LoggerArea, type LoggerLevelsTarget } from './logger/logger-area.ts';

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
  /** Forgets the versions the areas applied; the areas stay registered. Only for tests. */
  $testReset(): void;
}

class HubAreasImpl implements HubAreas {
  private _isErrors = false;
  private _logger: LoggerArea | undefined;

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

  $testReset(): void {
    this._logger?.$testReset();
  }
}

/** The hub areas of this package. */
export const hubAreas: HubAreas = new HubAreasImpl();
