// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { ComponentStatusItems } from './health/component-status.ts';
import { HealthStatusItems } from './health/health-status.ts';
import { InfoDependenciesItems } from './health/info-dependencies.ts';
import { ServiceStageItems } from './health/service-stage.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(ComponentStatusItems, FQN.of('ComponentStatus'));
defineLiteral(HealthStatusItems, FQN.of('HealthStatus'));
defineLiteral(InfoDependenciesItems, FQN.of('InfoDependencies'));
defineLiteral(ServiceStageItems, FQN.of('ServiceStage'));
