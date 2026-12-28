import { expect, it } from 'vitest';
import { managedStageAllowed } from './ManagedOperationsStage';
it('never enables the managed stage from production mode or fixture mode on a remote host', () => {
  expect(managedStageAllowed('production', 'example.com', '1')).toBe(false);
  expect(managedStageAllowed('e2e-multidevice-stage', 'example.com', '1')).toBe(false);
  expect(managedStageAllowed('staging', 'example.com')).toBe(false);
  expect(managedStageAllowed('staging', 'example.com', '1')).toBe(true);
  expect(managedStageAllowed('e2e-multidevice-stage', '127.0.0.1')).toBe(true);
});
