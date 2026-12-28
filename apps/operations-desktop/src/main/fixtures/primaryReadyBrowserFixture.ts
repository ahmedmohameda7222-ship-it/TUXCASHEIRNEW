// Opt-in isolated browser acceptance surface. Not a real TUX production screen.
import { SecondaryReadyHttpGateway } from '../../../../../packages/sync/src/secondaryReadyHttpGateway';
import {
  SupabaseDeviceSessionManager,
  type SupabaseDeviceSessionRecord,
} from '../../../../../packages/sync/src/supabaseDeviceSession';

const data = (
  window as unknown as {
    __TUX_READY_FIXTURE__: { session: SupabaseDeviceSessionRecord; dayId: string; orderId: string };
  }
).__TUX_READY_FIXTURE__;
const manager = new SupabaseDeviceSessionManager({
  projectUrl: location.origin,
  publishableKey: 'local-fixture-key',
  store: { load: async () => data.session, save: async () => undefined },
});
const gateway = new SecondaryReadyHttpGateway({
  projectUrl: location.origin,
  shopId: data.session.shopId,
  deviceId: data.session.deviceId,
  dayId: data.dayId,
  sessionManager: manager,
});
const status = document.querySelector<HTMLElement>('#status')!,
  command = document.querySelector<HTMLElement>('#command')!,
  error = document.querySelector<HTMLElement>('#error')!;
const login = document.querySelector<HTMLButtonElement>('#login')!,
  ready = document.querySelector<HTMLButtonElement>('#ready')!,
  refresh = document.querySelector<HTMLButtonElement>('#refresh')!,
  pin = document.querySelector<HTMLInputElement>('#pin')!;
let revision = 0,
  currentCommand: string | null = null;
async function read() {
  const projection = await gateway.readReady(data.orderId);
  status.textContent = projection.readyForPickup ? 'Ready for pickup' : 'Preparing';
  revision = projection.revision;
  ready.disabled = projection.readyForPickup;
  if (currentCommand) command.textContent = (await gateway.status(currentCommand)).state;
}
function action(work: () => Promise<void>) {
  return async () => {
    error.textContent = '';
    try {
      await work();
    } catch {
      error.textContent = 'Connection or authorization failed. No independent local write.';
    }
  };
}
login.onclick = action(async () => {
  await gateway.login(pin.value);
  pin.value = '';
  login.disabled = true;
  refresh.disabled = false;
  await read();
});
ready.onclick = action(async () => {
  ready.disabled = true;
  currentCommand ??= crypto.randomUUID();
  const queued = await gateway.submitReady({
    commandId: currentCommand,
    orderId: data.orderId,
    revision,
  });
  command.textContent = queued.state;
});
refresh.onclick = action(read);
