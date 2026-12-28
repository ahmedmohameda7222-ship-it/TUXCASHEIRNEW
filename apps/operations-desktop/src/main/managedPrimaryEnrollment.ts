// Main-process-only adapter. The ordinary public .exe and renderer never see
// a provisioning secret. An authorized owner/backend prepares the exact device
// after existing authenticated bootstrap; a secured OS vault holds the capsule.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface EnrollmentIdentity {
  readonly shopId: string;
  readonly deviceId: string;
  readonly authUserId: string;
}
export interface PrimaryEnrollmentCapsule extends EnrollmentIdentity {
  readonly grantId: string;
  readonly token: string;
}
export interface PrimaryEnrollmentCapsuleStore {
  read(): Promise<PrimaryEnrollmentCapsule | null>;
  clear(expectedGrantId: string): Promise<void>;
}
export interface PrimaryEnrollmentGateway {
  claim(input: PrimaryEnrollmentCapsule): Promise<unknown>;
}
export type EnrollmentResult =
  { state: 'DISABLED' | 'NOT_PREAPPROVED' } | { state: 'BOUND'; bindingId: string };
export async function claimPreapprovedPrimaryEnrollment(input: {
  enabled?: boolean;
  identity: EnrollmentIdentity;
  store: PrimaryEnrollmentCapsuleStore;
  gateway: PrimaryEnrollmentGateway;
}): Promise<EnrollmentResult> {
  if (input.enabled !== true) return { state: 'DISABLED' };
  try {
    const id = input.identity;
    if (![id.shopId, id.deviceId, id.authUserId].every((v) => UUID.test(v))) throw Error();
    const capsule = await input.store.read();
    if (!capsule) return { state: 'NOT_PREAPPROVED' };
    if (
      capsule.shopId !== id.shopId ||
      capsule.deviceId !== id.deviceId ||
      capsule.authUserId !== id.authUserId ||
      !UUID.test(capsule.grantId) ||
      !/^[-_A-Za-z0-9]{43}$/.test(capsule.token)
    )
      throw Error();
    const result = await input.gateway.claim({
      shopId: id.shopId,
      deviceId: id.deviceId,
      authUserId: id.authUserId,
      grantId: capsule.grantId,
      token: capsule.token,
    });
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error();
    const r = result as Record<string, unknown>;
    if (
      r.state !== 'BOUND' ||
      r.shopId !== id.shopId ||
      r.deviceId !== id.deviceId ||
      r.authUserId !== id.authUserId ||
      r.grantId !== capsule.grantId ||
      typeof r.bindingId !== 'string' ||
      !UUID.test(r.bindingId)
    )
      throw Error();
    await input.store.clear(capsule.grantId);
    return { state: 'BOUND', bindingId: r.bindingId };
  } catch {
    throw Error(
      'Enrollment not confirmed. Preserve the existing device session and retry securely.',
    );
  }
}
