import { parseOperationsConfigurationBundle, parseOrderDraft } from '@tux/domain';
import { managedPosProjection } from '../packages/sync/src/managedPosProjection.js';
// Real same-origin managed Operations stage transport. Production stays
// hard-disabled, and database capability independently defaults to empty.
import {
  closeCounts,
  closeDigest,
  closeInteger,
} from '../packages/sync/src/multideviceCloseContract.js';
import {
  createPrimaryReadyBrokerHandler,
  createSecondaryReadyBrokerHandler,
  verifyReadyWorkerPin,
} from '../packages/sync/src/primaryReadyBrokerHandler.js';
import {
  readJsonBody,
  requireDeviceSession,
  requireSameOrigin,
  requireServerConfig,
  sendJson,
  type GatewayRequest,
  type GatewayResponse,
  type SupabaseServerConfig,
} from './supabaseGateway.js';

export function managedOperationsStageEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env['TUX_MANAGED_OPERATIONS_STAGE'] === '1' &&
    (env['VERCEL_ENV'] === 'preview' ||
      env['VERCEL_ENV'] === 'development' ||
      (env['VERCEL_ENV'] === undefined && env['NODE_ENV'] !== 'production'))
  );
}
function key(): string | null {
  return (
    process.env['TUX_SUPABASE_SERVICE_ROLE_KEY']?.trim() ||
    process.env['SUPABASE_SERVICE_ROLE_KEY']?.trim() ||
    null
  );
}
interface Scope {
  authUserId: string;
  deviceId: string;
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function object(v: unknown): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw Error('Invalid gateway object');
  return v as Record<string, unknown>;
}
class ManagedRpc {
  constructor(
    readonly config: SupabaseServerConfig,
    readonly serviceKey: string,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}
  async authenticate(token: string): Promise<string | null> {
    const r = await this.fetcher(this.config.projectUrl + '/auth/v1/user', {
      headers: { authorization: 'Bearer ' + token, apikey: this.config.publishableKey },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 401 || r.status === 403) return null;
    if (!r.ok) throw Error('Auth unavailable.');
    const user = object(await r.json()),
      id = user['id'];
    return typeof id === 'string' && uuidPattern.test(id) ? id : null;
  }
  async call(
    lane: 'primary' | 'secondary' | 'open' | 'close-readback',
    action: string,
    input: Scope & object,
  ): Promise<unknown> {
    const { authUserId, deviceId, ...payload } = input;
    const path =
      lane === 'close-readback'
        ? 'tux_ops_managed_primary_close_readback_v1'
        : lane === 'primary'
          ? 'tux_ops_managed_primary_gateway_v1'
          : lane === 'open'
            ? 'tux_ops_managed_primary_open_gateway_v1'
            : 'tux_ops_managed_secondary_gateway_v1';
    const r = await this.fetcher(this.config.projectUrl + '/rest/v1/rpc/' + path, {
      method: 'POST',
      headers: {
        apikey: this.serviceKey,
        authorization: 'Bearer ' + this.serviceKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(
        lane === 'close-readback'
          ? {
              p_auth: authUserId,
              p_device: deviceId,
              p_day: (payload as { dayId?: unknown }).dayId,
              p_epoch: (payload as { epoch?: unknown }).epoch,
            }
          : { p_auth: authUserId, p_device: deviceId, p_action: action, p_input: payload },
      ),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error('Managed operation not authorized or unavailable.');
    return r.json();
  }
}
export function createManagedStageHandlers(
  config: SupabaseServerConfig,
  serviceKey: string,
  fetcher?: typeof fetch,
) {
  const rpc = new ManagedRpc(config, serviceKey, fetcher);
  const secondary = (action: string, input: Scope & object) => rpc.call('secondary', action, input);
  const primary = (action: string, input: Scope & object) => rpc.call('primary', action, input);
  const authenticate = (token: string) => rpc.authenticate(token);
  const secondaryHandler = createSecondaryReadyBrokerHandler({
    authenticate,
    authenticatePin: async (scope, pin) => {
      const raw = await secondary('PIN_CANDIDATES', scope);
      if (!Array.isArray(raw) || raw.length > 100) throw Error('Invalid worker candidates.');
      const candidates = raw.map((x) => {
        const c = object(x);
        if (typeof c['workerId'] !== 'string' || typeof c['pinHash'] !== 'string')
          throw Error('Invalid worker candidate.');
        return { workerId: c['workerId'], pinHash: c['pinHash'] };
      });
      return verifyReadyWorkerPin(pin, candidates);
    },
    login: (x) => secondary('LOGIN', x),
    submit: (x) => secondary('SUBMIT_READY', x),
    submitDone: (x) => secondary('SUBMIT_DONE', x),
    read: (x) => secondary('READ_READY', x),
    readCollection: (x) => secondary('READ_COLLECTION', x),
    readManagedPickups: (x) => secondary('PICKUPS', x),
    status: (x) => secondary('COMMAND_STATUS', x),
    disconnect: (x) => secondary('DISCONNECT', x),
    pos: {
      registerDraft: (x) => secondary('REGISTER_POS_DRAFT', x),
      resolveDraft: (x) => secondary('RESOLVE_POS_DRAFT', x),
      readConfiguration: (x) => secondary('POS_CONFIGURATION', x),
      submit: async (x) => {
        const { commandId, draft: raw, ...scope } = x;
        const draft = parseOrderDraft(raw);
        const bundle = parseOperationsConfigurationBundle(
          await secondary('POS_CONFIGURATION', scope),
          draft.shopId,
        );
        const validated = managedPosProjection(draft, bundle.snapshot, {
          shopId: draft.shopId,
          businessDayId: scope.dayId,
          configurationVersion: scope.configurationVersion,
        });
        const payload = {
          ...scope,
          commandId,
          draft: validated.draft,
          projection: validated.projection,
        };
        return secondary('SUBMIT_POS', payload);
      },
    },
    close: {
      prepare: (x) => secondary('CLOSE_PREPARE', x),
      status: (x) => secondary('CLOSE_STATUS', x),
      preview: (x) => secondary('CLOSE_PREVIEW', x),
      finalize: (x) => secondary('CLOSE_FINALIZE', x),
    },
  });
  const apply = async (
    action: string,
    x: Parameters<
      NonNullable<Parameters<typeof createPrimaryReadyBrokerHandler>[0]['materializeDone']>
    >[0],
  ) => {
    const result = await primary(action, x);
    if (result !== 'ACKNOWLEDGED') throw Error('Atomic acknowledgment absent.');
    return 'ACKNOWLEDGED' as const;
  };
  const primaryHandler = createPrimaryReadyBrokerHandler({
    authenticate,
    claim: (x) => primary('CLAIM_READY', x),
    claimSettlement: (x) => primary('CLAIM_SETTLEMENT', x),
    claimManaged: (x) => primary('CLAIM_MANAGED', x),
    materialize: (x) => apply('MATERIALIZE_READY', x),
    materializeDone: (x) => apply('MATERIALIZE_DONE', x),
    materializePos: (x) => apply('MATERIALIZE_POS', x),
    rejectPos: (x) => primary('REJECT_POS', x),
    materializeLocalDone: (x) => apply('MATERIALIZE_LOCAL_DONE', x),
    materializeLocalExpense: (x) => apply('MATERIALIZE_LOCAL_EXPENSE', x),
    materializeLocalDelivery: (x) => apply('MATERIALIZE_LOCAL_DELIVERY', x),
    materializeLocalPos: async (x) => {
      const draft = parseOrderDraft(x.draft);
      const payload = object(x.envelope['payload']);
      const configurationVersion = payload['configurationVersion'];
      if (
        typeof configurationVersion !== 'number' ||
        !Number.isSafeInteger(configurationVersion) ||
        configurationVersion < 1
      )
        throw Error('Local historical configuration invalid.');
      const scope = {
        authUserId: x.authUserId,
        deviceId: x.deviceId,
        dayId: x.dayId,
        epoch: x.epoch,
        configurationVersion,
      };
      const bundle = parseOperationsConfigurationBundle(
        await primary('LOCAL_POS_CONFIG', scope),
        draft.shopId,
      );
      const validated = managedPosProjection(draft, bundle.snapshot, {
        shopId: draft.shopId,
        businessDayId: x.dayId,
        configurationVersion,
      });
      const localPayload = { ...x, draft: validated.draft, projection: validated.projection };
      const result = await primary('MATERIALIZE_LOCAL_POS', localPayload);
      if (result !== 'ACKNOWLEDGED') throw Error('Local atomic acknowledgment absent.');
      return 'ACKNOWLEDGED';
    },
    close: {
      status: (x) => primary('CLOSE_STATUS', x),
      freeze: (x) => primary('CLOSE_FREEZE', x),
      verify: (x) => primary('CLOSE_VERIFY', x),
    },
  });
  return {
    secondaryHandler,
    primaryHandler,
    preparePrimaryOpen: async (
      token: string,
      deviceId: string,
      pin: string,
      activationId: string,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const raw = await rpc.call('open', 'PIN_CANDIDATES', { authUserId: user, deviceId });
      if (!Array.isArray(raw) || raw.length > 100) throw Error('Invalid primary workers.');
      const candidates = raw.map((x) => {
        const c = object(x);
        if (typeof c['workerId'] !== 'string' || typeof c['pinHash'] !== 'string')
          throw Error('Invalid primary worker.');
        return { workerId: c['workerId'], pinHash: c['pinHash'] };
      });
      const worker = await verifyReadyWorkerPin(pin, candidates);
      if (!worker) return null;
      const input = {
        authUserId: user,
        deviceId,
        workerId: worker.workerId,
        credentialDigest: worker.credentialDigest,
        activationId,
      };
      return rpc.call('open', 'PREPARE', input);
    },
    acknowledgePrimaryHydration: async (
      token: string,
      deviceId: string,
      activationId: string,
      hydrationId: string,
      genesisDigest: string,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const input = { authUserId: user, deviceId, activationId, hydrationId, genesisDigest };
      return rpc.call('open', 'ACK_HYDRATION', input);
    },
    acknowledgePrimaryStockBaseline: async (
      token: string,
      deviceId: string,
      proof: {
        activationId: string;
        proofId: string;
        watermark: string;
        movementCount: number;
        itemCount: number;
        digest: string;
      },
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const input = { authUserId: user, deviceId, ...proof };
      return rpc.call('open', 'ACK_STOCK_BASELINE', input);
    },
    prepareInitialAttendance: async (
      token: string,
      deviceId: string,
      pin: string,
      activationId: string,
      stockProofId: string,
      configurationVersion: number,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const raw = await rpc.call('open', 'PIN_CANDIDATES', { authUserId: user, deviceId });
      if (!Array.isArray(raw) || raw.length > 100) throw Error('Invalid primary workers.');
      const candidates = raw.map((x) => {
        const c = object(x);
        if (typeof c['workerId'] !== 'string' || typeof c['pinHash'] !== 'string')
          throw Error('Invalid primary worker.');
        return { workerId: c['workerId'], pinHash: c['pinHash'] };
      });
      const worker = await verifyReadyWorkerPin(pin, candidates);
      if (!worker) return null;
      const input = {
        authUserId: user,
        deviceId,
        activationId,
        stockProofId,
        configurationVersion,
        workerId: worker.workerId,
        credentialDigest: worker.credentialDigest,
      };
      return rpc.call('open', 'PREPARE_INITIAL_ATTENDANCE', input);
    },
    acknowledgeInitialAttendance: async (
      token: string,
      deviceId: string,
      activationId: string,
      workerSessionId: string,
      digest: string,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const input = { authUserId: user, deviceId, activationId, workerSessionId, digest };
      return rpc.call('open', 'ACK_INITIAL_ATTENDANCE', input);
    },
    readPreparedRecovery: async (
      token: string,
      deviceId: string,
      activationId: string,
      businessDayId: string,
    ) => {
      const user = await authenticate(token);
      if (!user) return { authorized: false as const };
      const input = { authUserId: user, deviceId, activationId, businessDayId };
      return {
        authorized: true as const,
        preview: await rpc.call('open', 'READ_PREPARED_RECOVERY', input),
      };
    },
    verifyManagedPrimaryPin: async(token:string,deviceId:string,pin:string)=>{
      const user=await authenticate(token);if(!user)return null;
      const raw=await rpc.call('open','PIN_CANDIDATES',{authUserId:user,deviceId});
      if(!Array.isArray(raw)||raw.length>100)throw Error('Primary worker candidates invalid.');
      const candidates=raw.map(x=>{const c=object(x);if(typeof c['workerId']!=='string'||typeof c['pinHash']!=='string')throw Error('Invalid worker candidate.');return {workerId:c['workerId'],pinHash:c['pinHash']}});
      const worker=await verifyReadyWorkerPin(pin,candidates);return worker?{workerId:worker.workerId}:null;
    },
    primaryActivation: async(token:string,deviceId:string,pin:string,expectedWorkerId:string,action:'PREFLIGHT_ACTIVATION'|'COMMIT_ACTIVATION',payload:Record<string,unknown>)=>{
      const user=await authenticate(token);if(!user)return null;
      const raw=await rpc.call('open','PIN_CANDIDATES',{authUserId:user,deviceId});
      if(!Array.isArray(raw)||raw.length>100)throw Error('Primary worker candidates invalid.');
      const candidates=raw.map(x=>{const c=object(x);if(typeof c['workerId']!=='string'||typeof c['pinHash']!=='string')throw Error('Invalid worker candidate.');return {workerId:c['workerId'],pinHash:c['pinHash']}});
      const worker=await verifyReadyWorkerPin(pin,candidates);if(!worker||worker.workerId!==expectedWorkerId)return null;
      const input={authUserId:user,deviceId,...payload,workerId:worker.workerId,credentialDigest:worker.credentialDigest};
      return rpc.call('open',action,input);
    },
    verifyPreparedRecoveryActor: async(token:string,deviceId:string,activationId:string,businessDayId:string,epoch:number,pin:string,expectedWorkerId:string)=>{
      const user=await authenticate(token);if(!user)return false;
      const previewInput={authUserId:user,deviceId,activationId,businessDayId};const preview=object(await rpc.call('open','READ_PREPARED_RECOVERY',previewInput));
      if(preview['state']!=='PREPARED_EMPTY_RECONCILIATION_REQUIRED'||preview['businessDayId']!==businessDayId||preview['activationId']!==activationId||preview['writerEpoch']!==epoch)return false;
      const raw=await rpc.call('open','PIN_CANDIDATES',{authUserId:user,deviceId});if(!Array.isArray(raw)||raw.length>100)throw Error('Prepared recovery workers invalid.');
      const candidates=raw.map(x=>{const c=object(x);if(typeof c['workerId']!=='string'||typeof c['pinHash']!=='string')throw Error('Invalid worker candidate.');return {workerId:c['workerId'],pinHash:c['pinHash']}});
      return (await verifyReadyWorkerPin(pin,candidates))?.workerId===expectedWorkerId;
    },
    finalizePreparedRecovery: async (
      token: string,
      deviceId: string,
      pin: string,
      expectedWorkerId: string,
      payload: Record<string, unknown>,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const candidatesRaw = await rpc.call('open', 'PIN_CANDIDATES', {
        authUserId: user,
        deviceId,
      });
      if (!Array.isArray(candidatesRaw) || candidatesRaw.length > 100)
        throw Error('Prepared recovery workers invalid.');
      const candidates = candidatesRaw.map((x) => {
        const c = object(x);
        if (typeof c['workerId'] !== 'string' || typeof c['pinHash'] !== 'string')
          throw Error('Invalid worker candidate.');
        return { workerId: c['workerId'], pinHash: c['pinHash'] };
      });
      const worker = await verifyReadyWorkerPin(pin, candidates);
      if (!worker || worker.workerId !== expectedWorkerId) return null;
      const input = {
        authUserId: user,
        deviceId,
        ...payload,
        workerId: worker.workerId,
        credentialDigest: worker.credentialDigest,
      };
      return rpc.call('open', 'FINALIZE_PREPARED_RECOVERY', input);
    },
    readFinalClose: async (token: string, deviceId: string, dayId: string, epoch: number) => {
      const user = await authenticate(token);
      if (!user) return { authorized: false as const };
      const input = { authUserId: user, deviceId, dayId, epoch };
      return {
        authorized: true as const,
        outcome: await rpc.call('close-readback', 'READ_FINAL_CLOSE', input),
      };
    },
    readPrimaryClock: async (
      token: string,
      deviceId: string,
      activationId: string,
      businessDayId: string,
    ) => {
      const user = await authenticate(token);
      if (!user) return null;
      const input = { authUserId: user, deviceId, activationId, businessDayId };
      return rpc.call('open', 'READ_CLOCK', input);
    },
    discover: async (token: string, deviceId: string) => {
      const user = await authenticate(token);
      if (!user) return null;
      return secondary('DISCOVER', { authUserId: user, deviceId });
    },
  };
}
async function forwardResult(response: GatewayResponse, upstream: Response) {
  response.statusCode = upstream.status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.end(await upstream.text());
}
export async function managedOperationsGateway(
  request: GatewayRequest,
  response: GatewayResponse,
  lane: 'secondary' | 'primary',
) {
  if (!managedOperationsStageEnabled()) {
    sendJson(response, 404, { error: 'managed_operations_disabled' });
    return;
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }
  const config = requireServerConfig(response),
    serviceKey = key();
  if (!config) return;
  if (!serviceKey) {
    sendJson(response, 503, { error: 'managed_operations_unavailable' });
    return;
  }
  const handlers = createManagedStageHandlers(config, serviceKey);
  let token: string, deviceId: string;
  if (lane === 'secondary') {
    // Browser authority always derives from existing HttpOnly device cookies.
    if (!request.headers.origin) {
      sendJson(response, 403, { error: 'origin_not_allowed' });
      return;
    }
    if (!requireSameOrigin(request, response)) return;
    const session = await requireDeviceSession(request, response, config);
    if (!session) return;
    token = session.accessToken;
    deviceId = session.deviceId;
  } else {
    // Native primary explicitly presents its enrolled device session.
    const header = request.headers.authorization;
    const rawDevice = request.headers['x-tux-device-id'];
    if (
      typeof header !== 'string' ||
      !header.toLowerCase().startsWith('bearer ') ||
      typeof rawDevice !== 'string' ||
      !uuidPattern.test(rawDevice)
    ) {
      sendJson(response, 401, { error: 'device_authentication_required' });
      return;
    }
    token = header.slice(7).trim();
    deviceId = rawDevice;
  }
  let body: Record<string, unknown>;
  try {
    body = object(await readJsonBody(request));
    if (JSON.stringify(body).length > 256 * 1024) throw Error('too large');
  } catch {
    sendJson(response, 400, { error: 'invalid_managed_request' });
    return;
  }
  try {
    if(lane==='primary'&&body['action']==='VERIFY_MANAGED_PRIMARY_PIN'){
      const pin=body['pin'];if(Object.keys(body).length!==2||typeof pin!=='string'||!/^\d{4,12}$/.test(pin)){sendJson(response,400,{error:'invalid_primary_pin'});return;}
      const worker=await handlers.verifyManagedPrimaryPin(token,deviceId,pin);if(!worker){sendJson(response,401,{error:'worker_pin_not_authorized'});return;}
      await forwardResult(response,Response.json(worker));return;
    }
    if(lane==='primary'&&(body['action']==='PREFLIGHT_ACTIVATION'||body['action']==='COMMIT_ACTIVATION')){
      const action=body['action'],pin=body['pin'],worker=body['expectedWorkerId'],activationId=body['activationId'],attemptId=body['attemptId'];
      const fields=['action','pin','expectedWorkerId','activationId','attemptId',...(action==='PREFLIGHT_ACTIVATION'?['hydrationId','genesisDigest','stockProofId','configurationVersion','workerSessionId','attendanceDigest']:['proofDigest'])];
      let payload:Record<string,unknown>;
      try{if(Object.keys(body).length!==fields.length||!fields.every(f=>Object.hasOwn(body,f))||typeof pin!=='string'||!/^\d{4,12}$/.test(pin)||![worker,activationId,attemptId].every(v=>typeof v==='string'&&uuidPattern.test(v)))throw Error('Invalid activation input.');
       if(action==='PREFLIGHT_ACTIVATION'){if(![body['hydrationId'],body['stockProofId'],body['workerSessionId']].every(v=>typeof v==='string'&&uuidPattern.test(v)))throw Error('Invalid proof IDs.');payload={activationId,attemptId,hydrationId:body['hydrationId'],genesisDigest:closeDigest(body['genesisDigest']),stockProofId:body['stockProofId'],configurationVersion:closeInteger(body['configurationVersion'],1,2147483647),workerSessionId:body['workerSessionId'],attendanceDigest:closeDigest(body['attendanceDigest'])};}
       else payload={activationId,attemptId,proofDigest:closeDigest(body['proofDigest'])};
      }catch{sendJson(response,400,{error:'invalid_primary_activation'});return;}
      const result=await handlers.primaryActivation(token,deviceId,pin as string,worker as string,action,payload);if(result===null){sendJson(response,401,{error:'worker_pin_not_authorized'});return;}
      await forwardResult(response,Response.json(result));return;
    }
    if(lane==='primary'&&body['action']==='VERIFY_PREPARED_RECOVERY_ACTOR'){
      const {activationId,dayId,epoch,pin,expectedWorkerId}=body;
      if(Object.keys(body).length!==6||![activationId,dayId,expectedWorkerId].every(v=>typeof v==='string'&&uuidPattern.test(v))||typeof epoch!=='number'||!Number.isSafeInteger(epoch)||epoch<1||typeof pin!=='string'||!/^\d{4,12}$/.test(pin)){sendJson(response,400,{error:'invalid_prepared_recovery'});return;}
      const verified=await handlers.verifyPreparedRecoveryActor(token,deviceId,activationId as string,dayId as string,epoch,pin,expectedWorkerId as string);await forwardResult(response,Response.json({verified}));return;
    }
    if (
      lane === 'primary' &&
      (body['action'] === 'READ_PREPARED_RECOVERY' ||
        body['action'] === 'FINALIZE_PREPARED_RECOVERY')
    ) {
      const activationId = body['activationId'],
        dayId = body['dayId'],
        epoch = body['epoch'];
      if (
        typeof activationId !== 'string' ||
        !uuidPattern.test(activationId) ||
        typeof dayId !== 'string' ||
        !uuidPattern.test(dayId) ||
        typeof epoch !== 'number' ||
        !Number.isSafeInteger(epoch) ||
        epoch < 1
      ) {
        sendJson(response, 400, { error: 'invalid_prepared_recovery' });
        return;
      }
      if (body['action'] === 'READ_PREPARED_RECOVERY') {
        if (Object.keys(body).length !== 4) {
          sendJson(response, 400, { error: 'invalid_prepared_recovery' });
          return;
        }
        const result = await handlers.readPreparedRecovery(token, deviceId, activationId, dayId);
        if (!result.authorized) {
          sendJson(response, 401, { error: 'device_authentication_required' });
          return;
        }
        const preview = object(result.preview);
        if (
          preview['businessDayId'] !== dayId ||
          preview['activationId'] !== activationId ||
          ('writerEpoch' in preview && preview['writerEpoch'] !== epoch)
        )
          throw Error('Prepared recovery scope changed.');
        await forwardResult(response, Response.json(preview));
        return;
      }
      const fields = [
        'action',
        'activationId',
        'dayId',
        'epoch',
        'expectedWorkerId',
        'pin',
        'commandId',
        'fingerprint',
        'sealId',
        'localFenceId',
        'highwater',
        'journalDigest',
        'draftsResolved',
        'counts',
      ];
      let payload: Record<string, unknown>;
      const pin = body['pin'],
        worker = body['expectedWorkerId'];
      try {
        if (
          Object.keys(body).length !== fields.length ||
          !fields.every((f) => Object.hasOwn(body, f)) ||
          typeof pin !== 'string' ||
          !/^\d{4,12}$/.test(pin) ||
          typeof worker !== 'string' ||
          !uuidPattern.test(worker) ||
          ![body['commandId'], body['sealId'], body['localFenceId']].every(
            (v) => typeof v === 'string' && uuidPattern.test(v),
          ) ||
          body['draftsResolved'] !== true ||
          closeInteger(body['highwater'], 0, 0) !== 0
        )
          throw Error('Prepared recovery input invalid.');
        payload = {
          activationId,
          businessDayId: dayId,
          commandId: body['commandId'],
          fingerprint: closeDigest(body['fingerprint']),
          sealId: body['sealId'],
          localFenceId: body['localFenceId'],
          highwater: 0,
          journalDigest: closeDigest(body['journalDigest']),
          draftsResolved: true,
          counts: closeCounts(body['counts']),
        };
      } catch {
        sendJson(response, 400, { error: 'invalid_prepared_recovery' });
        return;
      }
      const outcome = await handlers.finalizePreparedRecovery(
        token,
        deviceId,
        pin as string,
        worker as string,
        payload,
      );
      if (outcome === null) {
        sendJson(response, 401, { error: 'worker_pin_not_authorized' });
        return;
      }
      const result = object(outcome);
      if (
        result['state'] !== 'CLOSED' ||
        result['businessDayId'] !== dayId ||
        result['activationId'] !== activationId ||
        result['writerEpoch'] !== epoch ||
        result['endedByWorkerId'] !== worker
      )
        throw Error('Prepared canonical close scope changed.');
      await forwardResult(response, Response.json(result));
      return;
    }
    if (lane === 'primary' && body['action'] === 'READ_FINAL_CLOSE') {
      const dayId = body['dayId'],
        epoch = body['epoch'];
      if (
        Object.keys(body).length !== 3 ||
        typeof dayId !== 'string' ||
        !uuidPattern.test(dayId) ||
        typeof epoch !== 'number' ||
        !Number.isSafeInteger(epoch) ||
        epoch < 1
      ) {
        sendJson(response, 400, { error: 'invalid_managed_request' });
        return;
      }
      const closed = await handlers.readFinalClose(token, deviceId, dayId, epoch);
      if (!closed.authorized) {
        sendJson(response, 401, { error: 'device_authentication_required' });
        return;
      }
      await forwardResult(response, Response.json(closed.outcome));
      return;
    }
    if (
      lane === 'primary' &&
      (body['action'] === 'PREPARE_PRIMARY_OPEN' ||
        body['action'] === 'ACK_PRIMARY_HYDRATION' ||
        body['action'] === 'ACK_PRIMARY_STOCK_BASELINE' ||
        body['action'] === 'PREPARE_INITIAL_ATTENDANCE' ||
        body['action'] === 'ACK_INITIAL_ATTENDANCE' ||
        body['action'] === 'READ_PRIMARY_CLOCK')
    ) {
      const action = body['action'],
        activationId = body['activationId'];
      if (typeof activationId !== 'string' || !uuidPattern.test(activationId)) {
        sendJson(response, 400, { error: 'invalid_primary_open' });
        return;
      }
      let result: unknown;
      if (action === 'PREPARE_PRIMARY_OPEN') {
        const pin = body['pin'];
        if (Object.keys(body).length !== 3 || typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.preparePrimaryOpen(token, deviceId, pin, activationId);
      } else if (action === 'READ_PRIMARY_CLOCK') {
        const businessDayId = body['businessDayId'];
        if (
          Object.keys(body).length !== 3 ||
          typeof businessDayId !== 'string' ||
          !uuidPattern.test(businessDayId)
        ) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.readPrimaryClock(token, deviceId, activationId, businessDayId);
      } else if (action === 'PREPARE_INITIAL_ATTENDANCE') {
        const pin = body['pin'],
          stockProofId = body['stockProofId'],
          configurationVersion = body['configurationVersion'];
        if (
          Object.keys(body).length !== 5 ||
          typeof pin !== 'string' ||
          !/^\d{4,12}$/.test(pin) ||
          typeof stockProofId !== 'string' ||
          !uuidPattern.test(stockProofId) ||
          typeof configurationVersion !== 'number' ||
          !Number.isSafeInteger(configurationVersion) ||
          configurationVersion < 1
        ) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.prepareInitialAttendance(
          token,
          deviceId,
          pin,
          activationId,
          stockProofId,
          configurationVersion,
        );
      } else if (action === 'ACK_INITIAL_ATTENDANCE') {
        const workerSessionId = body['workerSessionId'],
          digest = body['digest'];
        if (
          Object.keys(body).length !== 4 ||
          typeof workerSessionId !== 'string' ||
          !uuidPattern.test(workerSessionId) ||
          typeof digest !== 'string' ||
          !/^[0-9a-f]{64}$/.test(digest)
        ) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.acknowledgeInitialAttendance(
          token,
          deviceId,
          activationId,
          workerSessionId,
          digest,
        );
      } else if (action === 'ACK_PRIMARY_STOCK_BASELINE') {
        const proofId = body['proofId'],
          watermark = body['watermark'],
          movementCount = body['movementCount'],
          itemCount = body['itemCount'],
          digest = body['digest'];
        if (
          Object.keys(body).length !== 7 ||
          typeof proofId !== 'string' ||
          !uuidPattern.test(proofId) ||
          typeof watermark !== 'string' ||
          !/^\d{1,19}$/.test(watermark) ||
          typeof movementCount !== 'number' ||
          !Number.isSafeInteger(movementCount) ||
          movementCount < 0 ||
          typeof itemCount !== 'number' ||
          !Number.isSafeInteger(itemCount) ||
          itemCount < 0 ||
          typeof digest !== 'string' ||
          !/^[0-9a-f]{64}$/.test(digest)
        ) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.acknowledgePrimaryStockBaseline(token, deviceId, {
          activationId,
          proofId,
          watermark,
          movementCount,
          itemCount,
          digest,
        });
      } else {
        const hydrationId = body['hydrationId'],
          genesisDigest = body['genesisDigest'];
        if (
          Object.keys(body).length !== 4 ||
          typeof hydrationId !== 'string' ||
          !uuidPattern.test(hydrationId) ||
          typeof genesisDigest !== 'string' ||
          !/^[0-9a-f]{64}$/.test(genesisDigest)
        ) {
          sendJson(response, 400, { error: 'invalid_primary_open' });
          return;
        }
        result = await handlers.acknowledgePrimaryHydration(
          token,
          deviceId,
          activationId,
          hydrationId,
          genesisDigest,
        );
      }
      if (result === null) {
        sendJson(response, 401, { error: 'primary_open_not_authorized' });
        return;
      }
      await forwardResult(response, Response.json(result));
      return;
    }
    if (
      (lane === 'secondary' && body['action'] === 'DISCOVER_MANAGED_DAY') ||
      (lane === 'primary' && body['action'] === 'DISCOVER_PRIMARY_DAY')
    ) {
      if (Object.keys(body).length !== 1) {
        sendJson(response, 400, { error: 'invalid_managed_request' });
        return;
      }
      const found = await handlers.discover(token, deviceId);
      if (found === null) {
        sendJson(response, 404, { error: 'managed_day_not_available' });
        return;
      }
      if (lane === 'primary' && object(found)['writerRole'] !== 'PRIMARY') {
        sendJson(response, 403, { error: 'managed_primary_not_authorized' });
        return;
      }
      await forwardResult(response, Response.json(found));
      return;
    }
    const req = new Request('https://managed-operations.invalid', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'x-tux-device-id': deviceId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    await forwardResult(
      response,
      await (lane === 'secondary' ? handlers.secondaryHandler(req) : handlers.primaryHandler(req)),
    );
  } catch {
    sendJson(response, 503, { error: 'managed_operations_unavailable' });
  }
}
