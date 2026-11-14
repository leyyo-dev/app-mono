import { systemInfo } from '@leyyo/core';

/** What a change of the central application names: the service it is for and its version. */
export interface VersionedData {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** Raised by the central application with every change; an older one is skipped. */
  readonly version: number;
}

/**
 * What the areas of this package share about the data of the hub: it comes from outside, so every
 * field is checked whatever the type says, and a change is for this service or for every service.
 */
export interface HubData {
  /** The request of a resync: this service (when it has a name) and `extra`. */
  request(extra?: Readonly<Record<string, unknown>>): Record<string, unknown>;
  /** `data` as a record of fields; `undefined` when it is not an object (an array is not one). */
  recordOf(data: unknown): Readonly<Record<string, unknown>> | undefined;
  /** Whether every one of `fields` of `value` is missing or a text. */
  hasTexts(value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean;
  /** Whether `value` has a number `version` and, when given, a text `service`. */
  isVersioned(value: Readonly<Record<string, unknown>>): boolean;
  /** Whether the data is for this service and newer than the version `applied` last. */
  isForMe(data: VersionedData, applied: number): boolean;
}

class HubDataImpl implements HubData {
  request(extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
    return {
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      ...extra,
    };
  }

  recordOf(data: unknown): Readonly<Record<string, unknown>> | undefined {
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Readonly<Record<string, unknown>>)
      : undefined;
  }

  hasTexts(value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean {
    return fields.every((f) => value[f] === undefined || typeof value[f] === 'string');
  }

  isVersioned(value: Readonly<Record<string, unknown>>): boolean {
    return typeof value['version'] === 'number' && this.hasTexts(value, ['service']);
  }

  isForMe(data: VersionedData, applied: number): boolean {
    return (
      (data.service === undefined || data.service === systemInfo.serviceName) &&
      data.version > applied
    );
  }
}

/** The shared reading of hub data (not exported from the package). */
export const hubData: HubData = new HubDataImpl();
