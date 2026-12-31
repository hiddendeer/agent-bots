export {
  computeAllBotGrowthMetrics,
  computeBotGrowthMetric,
  computeGrowthLevel,
  defaultXpForEvent,
  flushTelemetryHeartbeat,
  getPlatformBridgeStatus,
  getTelemetryDashboard,
  recordTelemetryEvent,
  registerHeartbeatHook,
  registerPackageBindingResolver,
  resetTelemetryStoreCache,
  startTelemetryHeartbeatLoop,
  subscribeTelemetryEvents,
} from "./telemetry-store.ts";
export type * from "./types.ts";
