import './leyyo/guard.ts';
import { testResets } from '@leyyo/core';
import { analytics } from './analytics.ts';

export {
  analytics,
  type Analytics,
  type AnalyticsEvent,
  type AnalyticsOptions,
  type AnalyticsSink,
} from './analytics.ts';
export { AnalyticsHost } from './analytics.host.ts';
export { AnalyticsConfig } from './config/analytics.config.ts';
export { AmplitudeSink, type AmplitudeSinkOptions } from './sinks/amplitude.sink.ts';
export { MixpanelSink, type MixpanelSinkOptions } from './sinks/mixpanel.sink.ts';
export { PostHogSink, type PostHogSinkOptions } from './sinks/post-hog.sink.ts';
export { SegmentSink, type SegmentSinkOptions } from './sinks/segment.sink.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.analytics', () => {
  analytics.$testReset();
});
