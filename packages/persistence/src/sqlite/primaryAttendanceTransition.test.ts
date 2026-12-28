import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  instant,
  parseEntityId,
  type ShopId,
  type DeviceId,
  type WorkerId,
  type WorkerSessionId,
  type BusinessDayId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SafeSqliteOperationsDatabase';
import { SqliteOrderDraftStore } from './SqliteOrderDraftStore';
import { primaryJournalGenesis } from './primaryWriterJournal';
import {
  PRIMARY_ATTENDANCE_TRANSITION_SCHEMA,
  prepareAttendanceTransition,
  readAttendanceTransition,
  readCurrentAttendanceBinding,
  acknowledgeAttendanceTransition,
  type AttendanceTransitionChoice,
  type AttendanceTransitionOutcome,
  type AttendanceTransitionRequest,
} from './primaryAttendanceTransition';
import {
  beginPrimaryAttendanceTransition,
  resumePrimaryAttendanceTransition,
  type AttendanceTransitionDatabase,
} from './primaryAttendanceCoordinator';
function open(file: string, install = false): AttendanceTransitionDatabase & { close: () => void } {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys=ON');
  if (install) raw.exec(PRIMARY_ATTENDANCE_TRANSITION_SCHEMA);
  const atomic = async <T>(run: () => T): Promise<T> => {
    raw.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      raw.exec('COMMIT');
      return result;
    } catch (e) {
      if (raw.isTransaction) raw.exec('ROLLBACK');
      throw e;
    }
  };
  return {
    readAttendanceTransition: (scope, id) => atomic(() => readAttendanceTransition(raw, scope, id)),
    prepareAttendanceTransition: (scope, choice, ids) =>
      atomic(() => prepareAttendanceTransition(raw, scope, choice, ids)),
    acknowledgeAttendanceTransition: (scope, outcome) =>
      atomic(() => acknowledgeAttendanceTransition(raw, scope, outcome)),
    close: () => raw.close(),
  };
}
async function fixture(work: (d: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const data = await setup();
  try {
    await work(data);
  } finally {
    data.db.close();
    await rm(data.dir, { recursive: true, force: true });
  }
}
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'tux-att39-')),
    file = join(dir, 'pos.sqlite');
  const base = new SqliteOperationsDatabase(file),
    drafts = new SqliteOrderDraftStore(file);
  await base.initialize();
  await drafts.initialize();
  await drafts.close();
  const shopId = parseEntityId<ShopId>(randomUUID()),
    writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    target = parseEntityId<WorkerId>(randomUUID()),
    workerSessionId = parseEntityId<WorkerSessionId>(randomUUID());
  const scope = {
      shopId,
      writerDeviceId,
      businessDayId,
      writerEpoch: 8,
      activationId: randomUUID(),
    },
    opening = {
      shopId,
      deviceId: writerDeviceId,
      workerId,
      activationId: scope.activationId,
      hydrationId: randomUUID(),
    },
    at = instant('2026-12-28T13:00:00Z');
  await base.transaction(async (tx) => {
    await tx.shops.put({ id: shopId, name: 'Fixture', active: true });
    await tx.devices.put({ id: writerDeviceId, shopId, label: 'Fixture', active: true });
    for (const id of [workerId, target])
      await tx.workers.put({
        id,
        shopId,
        displayName: 'Fixture',
        pinHash: 'fixture',
        active: true,
      });
    await tx.configuration.put({
      shopId,
      version: 1,
      updatedAt: at,
      categories: [],
      products: [],
      modifiers: [],
      productModifierLinks: [],
      comboBeverageOptions: [],
      recipeLines: [],
      orderTypes: [],
      paymentMethods: [],
      deliveryZones: [],
    });
    await tx.inventory.setInventorySyncCursor(shopId, '0', at);
  });
  await base.prepareLocalPrimaryOpen(opening);
  await base.hydratePreparedPrimaryOpen({
    ...scope,
    state: 'SERVER_PREPARED',
    workerId,
    configurationVersion: 1,
    startedAt: at,
    serverNow: at,
    requiresPreviousDayClose: false,
  });
  const stockProof = await base.readPreparedLocalStockBaseline(opening),
    req = await base.prepareInitialAttendanceRequest(opening, stockProof);
  const reservation = await base.hydratePreparedInitialAttendance(opening, {
    ...req,
    state: 'ATTENDANCE_PREPARED',
    reservationOnly: true,
    shopId,
    businessDayId,
    workerId,
    workerSessionId,
    startedAt: at,
    requiresPreviousDayClose: false,
  });
  const intent = {
    ...scope,
    attemptId: randomUUID(),
    workerId,
    workerSessionId,
    hydrationId: opening.hydrationId,
    genesisDigest: primaryJournalGenesis(scope),
    stockProofId: stockProof.proofId,
    configurationVersion: req.configurationVersion,
    attendanceDigest: reservation.digest,
  };
  await base.prepareLocalPrimaryActivationIntent(scope, intent);
  const preflight = {
    ...intent,
    state: 'PREFLIGHT_VERIFIED_NOT_ACTIVE' as const,
    proofDigest: 'f'.repeat(64),
  };
  await base.persistPreparedActivationProof(scope, preflight);
  await base.importCanonicalPrimaryActivation(scope, {
    ...scope,
    state: 'SERVER_ACTIVATED',
    attemptId: intent.attemptId,
    proofDigest: preflight.proofDigest,
    workerId,
    workerSessionId,
    startedAt: at,
    configurationVersion: 1,
    stockProofId: stockProof.proofId,
  });
  await base.close();
  const choice: AttendanceTransitionChoice = {
    kind: 'SWITCH_WORKER',
    previousWorkerId: workerId,
    previousSessionId: workerSessionId,
    previousPresenceId: randomUUID(),
    previousProofDigest: 'a'.repeat(64),
    targetWorkerId: target,
    nextPresenceId: randomUUID(),
    nextProofDigest: 'b'.repeat(64),
  };
  const db = open(file, true);
  const state = () => {
    const r = new DatabaseSync(file);
    try {
      return {
        sessions: r.prepare('SELECT * FROM worker_sessions ORDER BY id').all(),
        intents: r.prepare('SELECT * FROM operations_writer_attendance_transitions').all(),
        writer: r
          .prepare('SELECT state,highwater FROM operations_writer_state WHERE business_day_id=?')
          .get(businessDayId),
      };
    } finally {
      r.close();
    }
  };
  const outcome = (
    request: AttendanceTransitionRequest,
    disposition: 'END_SHIFT' | 'PRESERVE' = 'END_SHIFT',
  ): AttendanceTransitionOutcome => ({
    ...scope,
    commandId: request.commandId,
    localFenceId: request.localFenceId,
    kind: request.kind,
    journalHighwater: request.journalHighwater,
    journalDigest: request.journalDigest,
    state: 'ATTENDANCE_APPLIED',
    previousDisposition: disposition,
    transitionAt: '2026-12-28T13:02:00.000Z',
    previousPresenceId: request.previousPresenceId,
    nextPresenceId: request.nextPresenceId,
    nextPresenceExpiresAt: '2026-12-28T13:17:00.000Z',
    previousSession: {
      id: workerSessionId,
      workerId,
      shopId,
      businessDayId,
      deviceId: writerDeviceId,
      startedAt: at,
      endedAt: disposition === 'END_SHIFT' ? '2026-12-28T13:02:00.000Z' : null,
    },
    nextSession: {
      id: parseEntityId<WorkerSessionId>(randomUUID()),
      workerId: target,
      shopId,
      businessDayId,
      deviceId: writerDeviceId,
      startedAt: instant('2026-12-28T13:02:00Z'),
      endedAt: null,
    },
  });
  return { db, dir, file, scope, choice, workerId, target, workerSessionId, state, outcome };
}
const credentials = { currentPin: '1357', targetPin: '2468' };
it('durable pending blocks writer, preserves exact previous session and imports canonical switch once after lost response and restart', () =>
  fixture(async (d) => {
    let server: AttendanceTransitionOutcome | null = null;
    let calls = 0;
    const gateway = {
      verifyActors: async () => true,
      readOutcome: async () => server,
      finalize: async (_scope: unknown, r: AttendanceTransitionRequest) => {
        calls++;
        expect(d.state().intents).toHaveLength(1);
        expect(d.state().sessions).toHaveLength(1);
        server = d.outcome(r, 'PRESERVE');
        throw Error('response lost');
      },
    };
    await expect(
      beginPrimaryAttendanceTransition({
        database: d.db,
        gateway,
        scope: d.scope,
        credentials,
        choice: d.choice,
      }),
    ).rejects.toThrow('response lost');
    const raw = new DatabaseSync(d.file);
    try {
      expect(() =>
        raw.exec("UPDATE operations_writer_state SET state='CLOSE_PREPARING',seal_id='x'"),
      ).toThrow();
      expect(() =>
        raw.exec(
          "UPDATE operations_writer_attendance_transitions SET state='REJECTED',outcome_json='{}'",
        ),
      ).toThrow();
      expect(() =>
        raw.exec(
          "INSERT INTO order_drafts VALUES('" +
            d.scope.shopId +
            "','" +
            d.scope.businessDayId +
            "','scope',0,'checkout','2026-12-28','{}')",
        ),
      ).toThrow();
    } finally {
      raw.close();
    }
    const reopened = open(d.file);
    try {
      const r = await resumePrimaryAttendanceTransition({
        database: reopened,
        gateway,
        scope: d.scope,
        credentials,
      });
      expect(r).toEqual(server);
      expect(calls).toBe(1);
      expect(d.state().sessions).toHaveLength(2);
      expect(d.state().sessions.every((s) => s.ended_at === null)).toBe(true);
      expect(d.state().intents[0]?.state).toBe('APPLIED');
      expect(await reopened.acknowledgeAttendanceTransition(d.scope, r)).toEqual(r);
      expect(d.state().sessions).toHaveLength(2);
    } finally {
      reopened.close();
    }
  }));
it('canonical old wage end/new wage start atomic; injected ACK failure rolls back both and preserves original request', () =>
  fixture(async (d) => {
    const raw = new DatabaseSync(d.file);
    raw.exec(
      "CREATE TRIGGER fixture_fail_attendance_ack BEFORE UPDATE ON operations_writer_attendance_transitions BEGIN SELECT RAISE(ABORT,'ack crash');END;",
    );
    raw.close();
    let server: AttendanceTransitionOutcome | null = null;
    let calls = 0;
    const gateway = {
      verifyActors: async () => true,
      readOutcome: async () => server,
      finalize: async (_scope: unknown, r: AttendanceTransitionRequest) => {
        calls++;
        server = d.outcome(r);
        return server;
      },
    };
    const args = { database: d.db, gateway, scope: d.scope, credentials, choice: d.choice };
    await expect(beginPrimaryAttendanceTransition(args)).rejects.toThrow('ack crash');
    expect(d.state().sessions).toHaveLength(1);
    expect(d.state().sessions[0]?.ended_at).toBeNull();
    expect(d.state().intents[0]?.state).toBe('PENDING');
    const retry = new DatabaseSync(d.file);
    retry.exec('DROP TRIGGER fixture_fail_attendance_ack');
    retry.close();
    expect(await resumePrimaryAttendanceTransition(args)).toEqual(server);
    expect(calls).toBe(1);
    expect(d.state().sessions).toHaveLength(2);
    expect(d.state().sessions.find((s) => s.worker_id === d.workerId)?.ended_at).toBe(
      '2026-12-28T13:02:00.000Z',
    );
    // The old worker cannot be reopened as a second overlapping period.
    const applied = server!;
    if (applied.state !== 'ATTENDANCE_APPLIED') throw Error('fixture');
    await expect(
      d.db.prepareAttendanceTransition(
        d.scope,
        {
          ...d.choice,
          previousWorkerId: d.target,
          previousSessionId: applied.nextSession!.id,
          targetWorkerId: d.workerId,
          previousPresenceId: d.choice.nextPresenceId,
          previousProofDigest: d.choice.nextProofDigest,
          nextPresenceId: randomUUID(),
          nextProofDigest: 'c'.repeat(64),
        },
        { commandId: randomUUID(), localFenceId: randomUUID() },
      ),
    ).rejects.toThrow('cannot be reopened');
  }));
it('wrong PIN before barrier and exact rejected server outcome releases barrier; stale callback cannot close or start wages', () =>
  fixture(async (d) => {
    let calls = 0;
    const gateway = {
      verifyActors: async () => false,
      readOutcome: async () => null,
      finalize: async () => {
        calls++;
        throw Error('unexpected');
      },
    };
    const args = { database: d.db, gateway, scope: d.scope, credentials, choice: d.choice };
    await expect(beginPrimaryAttendanceTransition(args)).rejects.toThrow('PIN verification');
    expect(d.state().intents).toHaveLength(0);
    expect(calls).toBe(0);
    const pending = await d.db.prepareAttendanceTransition(d.scope, d.choice, {
      commandId: randomUUID(),
      localFenceId: randomUUID(),
    });
    const bad = d.outcome(pending.request);
    await expect(
      d.db.acknowledgeAttendanceTransition(d.scope, { ...bad, localFenceId: randomUUID() }),
    ).rejects.toThrow();
    expect(d.state().sessions).toHaveLength(1);
    expect(d.state().intents[0]?.state).toBe('PENDING');
    const rejected: AttendanceTransitionOutcome = {
      ...d.scope,
      commandId: pending.request.commandId,
      localFenceId: pending.request.localFenceId,
      kind: pending.request.kind,
      journalHighwater: pending.request.journalHighwater,
      journalDigest: pending.request.journalDigest,
      state: 'ATTENDANCE_REJECTED',
      code: 'WAIT_FOR_COMMAND_DRAIN',
    };
    expect(await d.db.acknowledgeAttendanceTransition(d.scope, rejected)).toEqual(rejected);
    expect(d.state().intents[0]?.state).toBe('REJECTED');
    expect(d.state().sessions).toHaveLength(1);
    expect(await d.db.readAttendanceTransition(d.scope)).toBeNull();
  }));
it('v39 preserves legacy single-open-session semantics while allowing historical ended shifts', () =>
  fixture(async (d) => {
    const raw = new DatabaseSync(d.file);
    try {
      raw.exec('PRAGMA foreign_keys=ON');
      const s = randomUUID(),
        day = randomUUID(),
        w1 = randomUUID(),
        w2 = randomUUID(),
        a = randomUUID(),
        b = randomUUID(),
        at = '2026-12-28T13:00:00.000Z';
      raw
        .prepare('INSERT INTO shops(id,name,active,payload_json) VALUES(?,?,1,?)')
        .run(s, 'Legacy', '{}');
      for (const worker of [w1, w2])
        raw
          .prepare(
            'INSERT INTO workers(id,shop_id,display_name,pin_hash,active,payload_json) VALUES(?,?,?,?,1,?)',
          )
          .run(worker, s, 'Legacy', 'hash', '{}');
      raw
        .prepare(
          "INSERT INTO business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no,payload_json) VALUES(?,?,'OPEN',?,?,0,'{}')",
        )
        .run(day, s, at, w1);
      const insert = raw.prepare(
        'INSERT INTO worker_sessions(id,shop_id,business_day_id,worker_id,started_at,payload_json) VALUES(?,?,?,?,?,?)',
      );
      insert.run(a, s, day, w1, at, '{}');
      expect(() => insert.run(b, s, day, w2, at, '{}')).toThrow(
        'Legacy day already has an open worker session',
      );
      raw
        .prepare('UPDATE worker_sessions SET ended_at=? WHERE id=?')
        .run('2026-12-28T13:01:00.000Z', a);
      insert.run(b, s, day, w2, at, '{}');
      expect(
        raw.prepare('SELECT count(*) n FROM worker_sessions WHERE business_day_id=?').get(day)?.n,
      ).toBe(2);
    } finally {
      raw.close();
    }
  }));
it('pending transition rejects economic scope, purchase intent and online-rejection draft, without closing Business Day', () =>
  fixture(async (d) => {
    const pending = await d.db.prepareAttendanceTransition(d.scope, d.choice, {
      commandId: randomUUID(),
      localFenceId: randomUUID(),
    });
    const r = new DatabaseSync(d.file);
    try {
      expect(() =>
        r
          .prepare(
            "INSERT INTO operations_writer_command_scope(singleton,shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest) VALUES(1,?,?,?,?,'LOCAL',?,?,'PLACE_ORDER',?)",
          )
          .run(
            d.scope.shopId,
            d.scope.businessDayId,
            d.scope.writerEpoch,
            randomUUID(),
            d.scope.writerDeviceId,
            d.workerId,
            'a'.repeat(64),
          ),
      ).toThrow('pending attendance transition');
      expect(() =>
        r
          .prepare(
            "INSERT INTO operations_writer_purchase_intents(shop_id,business_day_id,epoch,activation_id,writer_device_id,command_id,draft_json,state) VALUES(?,?,?,?,?,?,'{}','DRAFT')",
          )
          .run(
            d.scope.shopId,
            d.scope.businessDayId,
            d.scope.writerEpoch,
            d.scope.activationId,
            d.scope.writerDeviceId,
            randomUUID(),
          ),
      ).toThrow('pending attendance transition');
      expect(() =>
        r
          .prepare(
            "INSERT INTO operations_writer_online_rejections(shop_id,business_day_id,epoch,command_id,request_id,processing_order_id,worker_id,reason) VALUES(?,?,?,?,?,?,?,'Fixture')",
          )
          .run(
            d.scope.shopId,
            d.scope.businessDayId,
            d.scope.writerEpoch,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            d.workerId,
          ),
      ).toThrow('pending attendance transition');
      expect(
        r.prepare('SELECT status FROM business_days WHERE id=?').get(d.scope.businessDayId)?.status,
      ).toBe('OPEN');
    } finally {
      r.close();
    }
    expect((await d.db.readAttendanceTransition(d.scope))?.request).toEqual(pending.request);
  }));

it('ACK actor projection survives reboot and denies old local actor while their phone remains live; secondary source unaffected', () =>
  fixture(async (d) => {
    const pending = await d.db.prepareAttendanceTransition(d.scope, d.choice, {
      commandId: randomUUID(),
      localFenceId: randomUUID(),
    });
    const outcome = d.outcome(pending.request, 'PRESERVE');
    await d.db.acknowledgeAttendanceTransition(d.scope, outcome);
    const raw = new DatabaseSync(d.file);
    try {
      raw.exec('BEGIN IMMEDIATE');
      expect(readCurrentAttendanceBinding(raw, d.scope)).toMatchObject({
        state: 'CURRENT_ACTOR',
        workerId: d.target,
        presenceId: d.choice.nextPresenceId,
      });
      raw.exec('COMMIT');
      const cmd = raw.prepare(
        "INSERT INTO operations_writer_command_scope(singleton,shop_id,business_day_id,epoch,command_id,source,requester_device_id,worker_id,command_kind,input_digest) VALUES(1,?,?,?,?,?,?,?,'PLACE_ORDER',?)",
      );
      const oldArgs = [
        d.scope.shopId,
        d.scope.businessDayId,
        d.scope.writerEpoch,
        randomUUID(),
        'LOCAL',
        d.scope.writerDeviceId,
        d.workerId,
        'a'.repeat(64),
      ] as const;
      expect(() => cmd.run(...oldArgs)).toThrow('Current local attendance actor required');
      cmd.run(
        d.scope.shopId,
        d.scope.businessDayId,
        d.scope.writerEpoch,
        randomUUID(),
        'SECONDARY',
        d.scope.writerDeviceId,
        d.workerId,
        'a'.repeat(64),
      );
      raw.exec('DELETE FROM operations_writer_command_scope');
      cmd.run(
        d.scope.shopId,
        d.scope.businessDayId,
        d.scope.writerEpoch,
        randomUUID(),
        'LOCAL',
        d.scope.writerDeviceId,
        d.target,
        'a'.repeat(64),
      );
      raw.exec('DELETE FROM operations_writer_command_scope');
    } finally {
      if (raw.isTransaction) raw.exec('ROLLBACK');
      raw.close();
    }
  }));
