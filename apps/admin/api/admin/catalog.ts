import type {
  AdminSessionPrincipal,
  CatalogCommand,
  CatalogDirectPublishResult,
} from '@tux/admin-contracts';
import { z } from 'zod';

import {
  AdminAuthError,
  loadAdminSession,
  requireSessionCsrf,
} from '../../server/adminAuthService.js';
import { AdminAuthorizationError, requirePermission } from '../../server/authorization.js';
import { executeCatalogPricePublish } from '../../server/catalog/catalogPricePublishRoute.js';
import { handleCatalogImageRequest } from '../../server/catalog/catalogImageRoute.js';
import { resumeCatalogDraft } from '../../server/catalog/catalogDraftResume.js';
import {
  CatalogServiceError,
  createCatalogService,
  createSupabaseCatalogStore,
} from '../../server/catalog/catalogService.js';
import {
  createRecurringAvailabilityService,
  createSupabaseRecurringAvailabilityStore,
  RecurringAvailabilityServiceError,
} from '../../server/catalog/recurringAvailabilityService.js';
import { getAdminServerEnv } from '../../server/env.js';
import {
  firstHeader,
  readJsonObject,
  requireSameOrigin,
  sendJson,
  type AdminRequest,
  type AdminResponse,
} from '../../server/http.js';
import { readAdminSessionToken } from '../../server/session.js';
import { AdminSupabaseClient, AdminSupabaseError } from '../../server/supabaseAdmin.js';

const uuidSchema = z.guid();
const cairoLocalTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/);
const localTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/);
const bundleChangeSchema = z
  .object({
    kind: z.literal('bundle.replace'),
    bundleJson: z.record(z.string(), z.unknown()),
    changedPaths: z.array(z.string().min(1).max(240)).max(200).optional(),
  })
  .strict();

const catalogCopyBaseSchema = z.object({
  sourceShopId: uuidSchema,
  targetShopId: uuidSchema,
  targetDraftId: uuidSchema,
  expectedSourcePublishVersion: z.number().int().positive(),
  expectedTargetPublishVersion: z.number().int().nonnegative(),
  expectedTargetDraftRevision: z.number().int().positive(),
  selectedDomains: z
    .array(
      z.enum([
        'productPrices',
        'productAvailability',
        'categoryOrder',
        'categoryAvailability',
        'productOrder',
        'productCategoryAssignments',
        'comboBeverageOptions',
        'productModifierLinks',
        'modifierDefinitions',
        'recipeLines',
      ]),
    )
    .min(1)
    .max(10)
    .refine((domains) => new Set(domains).size === domains.length),
});

export const catalogCopySchema = z.discriminatedUnion('type', [
  catalogCopyBaseSchema
    .omit({ selectedDomains: true })
    .extend({ type: z.literal('catalog-copy.missing-preview') })
    .strict(),
  catalogCopyBaseSchema
    .omit({ selectedDomains: true })
    .extend({
      type: z.literal('catalog-copy.stage-created-entities'),
      selectedSourceCategoryIds: z.array(uuidSchema).max(100),
      selectedSourceProductIds: z.array(uuidSchema).max(200),
      creationFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      commandId: z.string().trim().min(1).max(128),
    })
    .strict(),
  catalogCopyBaseSchema.extend({ type: z.literal('catalog-copy.preview') }).strict(),
  catalogCopyBaseSchema
    .extend({
      type: z.literal('catalog-copy.apply'),
      previewFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      commandId: z.string().trim().min(1).max(160),
    })
    .strict(),
]);

export const catalogViewSchema = z.enum([
  'workspace',
  'advanced',
  'publishing',
  'recurring-availability',
]);

const minorSchema = z.number().int().min(0).max(2147483647);
const positionSchema = z.number().int().min(0).max(2147483647);
const definitionBase = z.object({
  id: uuidSchema,
  shopId: uuidSchema,
  name: z.string().trim().min(1).max(160),
  active: z.boolean(),
  sortOrder: positionSchema,
});
const directProductSchema = definitionBase
  .extend({
    categoryId: uuidSchema,
    slug: z.string().max(160).nullable(),
    description: z.string().max(600).nullable(),
    priceMinor: minorSchema,
    imageKey: z.string().max(512).nullable(),
    family: z.string().max(80).nullable(),
    bestSeller: z.boolean(),
    soldOut: z.boolean(),
    isCombo: z.boolean(),
    removableIngredients: z
      .array(
        z
          .object({
            id: uuidSchema,
            label: z.string().trim().min(1).max(80),
            inventoryItemId: z
              .string()
              .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
              .nullable(),
          })
          .strict(),
      )
      .max(12)
      .optional(),
  })
  .strict();
const relationBase = z.object({ shopId: uuidSchema, productId: uuidSchema });
const directPatchSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('product'),
      create: z.boolean(),
      product: directProductSchema,
      advanced: z
        .object({
          modifierLinks: z
            .array(
              relationBase
                .extend({
                  modifierId: uuidSchema,
                  maxQuantity: z.number().int().min(1).max(2147483647).nullable(),
                  sortOrder: positionSchema,
                })
                .strict(),
            )
            .max(200),
          comboBeverageOptions: z
            .array(
              z
                .object({
                  shopId: uuidSchema,
                  comboProductId: uuidSchema,
                  beverageProductId: uuidSchema,
                  sortOrder: positionSchema,
                })
                .strict(),
            )
            .max(200),
          recipeLines: z
            .array(
              relationBase
                .extend({
                  inventoryItemId: uuidSchema,
                  quantityMicros: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                })
                .strict(),
            )
            .max(200),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('category'),
      create: z.boolean(),
      definition: definitionBase
        .extend({
          slug: z.string().max(160).nullable(),
          description: z.string().max(600).nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('modifier'),
      create: z.boolean(),
      definition: definitionBase.extend({ priceMinor: minorSchema }).strict(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('delete'),
      entity: z.enum(['product', 'category', 'modifier']),
      id: uuidSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('reorder'),
      collection: z.enum(['categories', 'modifiers', 'products']),
      categoryId: uuidSchema.optional(),
      orderedIds: z.array(uuidSchema).min(1).max(500),
    })
    .strict(),
]);
const directCommand = z
  .object({
    type: z.literal('publish.direct'),
    shopId: uuidSchema,
    expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    commandId: uuidSchema,
    patch: directPatchSchema,
  })
  .strict();

export const catalogCommandSchema = z
  .discriminatedUnion('type', [
    directCommand,
    z
      .object({
        type: z.literal('draft.create'),
        shopId: uuidSchema,
        expectedVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(120).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal('draft.resume'),
        draftId: uuidSchema,
        shopId: uuidSchema,
        expectedVersion: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        type: z.literal('draft.save'),
        draftId: uuidSchema,
        shopId: uuidSchema,
        expectedDraftRevision: z.number().int().positive(),
        changes: z.array(bundleChangeSchema).length(1),
      })
      .strict(),
    z
      .object({
        type: z.literal('draft.publish'),
        draftId: uuidSchema,
        shopId: uuidSchema,
        expectedDraftRevision: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        requesterPin: z.string().min(1).max(64).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal('availability.set'),
        shopId: uuidSchema,
        productId: uuidSchema,
        soldOut: z.boolean(),
      })
      .strict(),
    z
      .object({
        type: z.literal('availability.recurring.save'),
        shopId: uuidSchema,
        ruleId: uuidSchema.nullable(),
        masterProductId: uuidSchema,
        daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7),
        startLocal: localTimeSchema,
        endLocal: localTimeSchema,
        available: z.boolean(),
        active: z.boolean(),
        expectedVersion: z.number().int().positive().nullable(),
      })
      .strict(),
    z
      .object({
        type: z.literal('version.restore'),
        shopId: uuidSchema,
        sourcePublishVersion: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        type: z.literal('draft.schedule'),
        draftId: uuidSchema,
        shopId: uuidSchema,
        expectedDraftRevision: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        localScheduledAt: cairoLocalTimestampSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal('schedule.cancel'),
        shopId: uuidSchema,
        scheduleId: uuidSchema,
      })
      .strict(),
  ])
  .superRefine((command, ctx) => {
    if (command.type !== 'publish.direct') return;
    const { patch, shopId } = command;
    const invalid = () =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid scoped catalog change' });
    if (patch.kind === 'product') {
      if (patch.product.shopId !== shopId) invalid();
      const advanced = patch.advanced;
      if (advanced) {
        const unique = (values: string[]) => new Set(values).size === values.length;
        const pid = patch.product.id;
        if (
          advanced.modifierLinks.some((x) => x.shopId !== shopId || x.productId !== pid) ||
          !unique(advanced.modifierLinks.map((x) => x.modifierId)) ||
          advanced.recipeLines.some((x) => x.shopId !== shopId || x.productId !== pid) ||
          !unique(advanced.recipeLines.map((x) => x.inventoryItemId)) ||
          advanced.comboBeverageOptions.some(
            (x) => x.shopId !== shopId || x.comboProductId !== pid || x.beverageProductId === pid,
          ) ||
          !unique(advanced.comboBeverageOptions.map((x) => x.beverageProductId)) ||
          (!patch.product.isCombo && advanced.comboBeverageOptions.length > 0)
        )
          invalid();
      }
    } else if (patch.kind === 'reorder') {
      if (
        new Set(patch.orderedIds).size !== patch.orderedIds.length ||
        (patch.collection === 'products') !== Boolean(patch.categoryId)
      )
        invalid();
    } else if (patch.kind !== 'delete' && patch.definition.shopId !== shopId) invalid();
  });

function handleFailure(response: AdminResponse, error: unknown): void {
  if (error instanceof AdminAuthError) {
    sendJson(response, error.status, { error: error.code });
    return;
  }
  if (error instanceof AdminAuthorizationError) {
    sendJson(response, 403, { error: error.code });
    return;
  }
  if (error instanceof CatalogServiceError) {
    const badRequest =
      error.code === 'invalid_change_set' || error.code === 'invalid_scheduled_time';
    sendJson(response, badRequest ? 400 : 502, { error: error.code });
    return;
  }
  if (error instanceof RecurringAvailabilityServiceError) {
    sendJson(response, 502, { error: error.code });
    return;
  }
  if (error instanceof AdminSupabaseError) {
    if (
      error.responseBody.includes('TUX_ADMIN_CATALOG_FORBIDDEN') ||
      error.responseBody.includes('TUX_ADMIN_CATALOG_SHOP_FORBIDDEN')
    ) {
      sendJson(response, 403, { error: 'permission_forbidden' });
      return;
    }
    console.error('Admin catalog database request failed', { status: error.status });
    sendJson(response, 502, { error: 'admin_backend_unavailable' });
    return;
  }
  console.error('Admin catalog request failed');
  sendJson(response, 500, { error: 'admin_request_failed' });
}

async function loadPrincipal(
  request: AdminRequest,
  client: AdminSupabaseClient,
  csrfRequired: boolean,
): Promise<AdminSessionPrincipal> {
  const token = readAdminSessionToken(firstHeader(request.headers.cookie));
  if (!token) throw new AdminAuthError('session_required', 401);
  const context = await loadAdminSession(token, client);
  if (csrfRequired) {
    requireSessionCsrf(context, firstHeader(request.headers['x-tux-admin-csrf']).trim());
  }
  return context.principal;
}

export default async function handler(
  request: AdminRequest,
  response: AdminResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return;
  }

  // Reuse the existing Catalog serverless function for binary image requests.
  // Its delegated handler enforces its own session, CSRF, tenant and upload limits.
  if (
    new URL(request.url ?? '/', 'http://admin.local').searchParams.get('__adminResource') ===
    'catalog-image'
  ) {
    await handleCatalogImageRequest(request, response);
    return;
  }

  try {
    const env = getAdminServerEnv();
    const client = new AdminSupabaseClient(env);
    const service = createCatalogService(createSupabaseCatalogStore(client));
    const recurringService = createRecurringAvailabilityService(
      createSupabaseRecurringAvailabilityStore(client),
    );

    if (request.method === 'GET') {
      const requestUrl = new URL(request.url ?? '/', 'http://admin.local');
      const shopId = uuidSchema.safeParse(requestUrl.searchParams.get('shopId'));
      const view = catalogViewSchema.safeParse(requestUrl.searchParams.get('view') ?? 'workspace');
      if (!shopId.success || !view.success) {
        sendJson(response, 400, { error: 'invalid_catalog_request' });
        return;
      }
      const principal = await loadPrincipal(request, client, false);
      if (view.data === 'publishing') {
        const publishing = await service.loadCatalogPublishing(shopId.data, principal);
        sendJson(response, 200, { ...publishing });
        return;
      }
      if (view.data === 'advanced') {
        const bundle = await service.loadCatalogAdvanced(shopId.data, principal);
        sendJson(response, 200, bundle);
        return;
      }
      if (view.data === 'recurring-availability') {
        const recurring = await recurringService.loadRecurringAvailability(shopId.data, principal);
        sendJson(response, 200, { ...recurring });
        return;
      }
      const workspace = await service.loadCatalogWorkspace(shopId.data, principal);
      sendJson(response, 200, { ...workspace });
      return;
    }

    if (!requireSameOrigin(request, response)) return;
    const rawCommand = await readJsonObject(request);
    if (
      typeof rawCommand === 'object' &&
      rawCommand !== null &&
      'type' in rawCommand &&
      (rawCommand.type === 'catalog-copy.preview' ||
        rawCommand.type === 'catalog-copy.apply' ||
        rawCommand.type === 'catalog-copy.missing-preview' ||
        rawCommand.type === 'catalog-copy.stage-created-entities')
    ) {
      const copy = catalogCopySchema.safeParse(rawCommand);
      if (!copy.success || copy.data.sourceShopId === copy.data.targetShopId) {
        sendJson(response, 400, { error: 'invalid_catalog_copy_request' });
        return;
      }
      const principal = await loadPrincipal(request, client, true);
      requirePermission(principal, 'catalog.view', copy.data.sourceShopId);
      requirePermission(principal, 'catalog.edit', copy.data.targetShopId);
      if (copy.data.type === 'catalog-copy.missing-preview') {
        const result = await client.rpc<Readonly<Record<string, unknown>>>(
          'preview_admin_catalog_missing_entities_v1',
          {
            p_employee_id: principal.employeeId,
            p_source_shop_id: copy.data.sourceShopId,
            p_target_shop_id: copy.data.targetShopId,
            p_target_draft_id: copy.data.targetDraftId,
            p_source_publish_version: copy.data.expectedSourcePublishVersion,
            p_target_publish_version: copy.data.expectedTargetPublishVersion,
            p_target_draft_revision: copy.data.expectedTargetDraftRevision,
          },
        );
        if (result['ok'] !== true && result['ok'] !== false) {
          sendJson(response, 502, { error: 'backend_contract_invalid' });
          return;
        }
        sendJson(response, result['ok'] === true ? 200 : 409, result);
        return;
      }
      if (copy.data.type === 'catalog-copy.stage-created-entities') {
        const categories = copy.data.selectedSourceCategoryIds;
        const products = copy.data.selectedSourceProductIds;
        if (
          categories.length + products.length === 0 ||
          new Set(categories).size !== categories.length ||
          new Set(products).size !== products.length
        ) {
          sendJson(response, 400, { error: 'invalid_catalog_copy_selection' });
          return;
        }
        if (products.length > 0) {
          requirePermission(principal, 'catalog.pricing', copy.data.targetShopId);
        }
        const result = await client.rpc<Readonly<Record<string, unknown>>>(
          'stage_admin_catalog_copy_created_entities_v1',
          {
            p_employee_id: principal.employeeId,
            p_source_shop_id: copy.data.sourceShopId,
            p_target_shop_id: copy.data.targetShopId,
            p_target_draft_id: copy.data.targetDraftId,
            p_source_publish_version: copy.data.expectedSourcePublishVersion,
            p_target_publish_version: copy.data.expectedTargetPublishVersion,
            p_target_draft_revision: copy.data.expectedTargetDraftRevision,
            p_source_category_ids: categories,
            p_source_product_ids: products,
            p_creation_fingerprint: copy.data.creationFingerprint,
            p_command_id: copy.data.commandId,
          },
        );
        if (result['ok'] !== true && result['ok'] !== false) {
          sendJson(response, 502, { error: 'backend_contract_invalid' });
          return;
        }
        sendJson(response, result['ok'] === true ? 200 : 409, result);
        return;
      }
      if (copy.data.selectedDomains.includes('recipeLines')) {
        requirePermission(principal, 'inventory.view', copy.data.sourceShopId);
        requirePermission(principal, 'inventory.adjust', copy.data.targetShopId);
      }
      if (
        copy.data.selectedDomains.includes('productPrices') ||
        copy.data.selectedDomains.includes('modifierDefinitions')
      ) {
        requirePermission(principal, 'catalog.pricing', copy.data.targetShopId);
      }
      const result = await client.rpc<Readonly<Record<string, unknown>>>(
        copy.data.type === 'catalog-copy.preview'
          ? 'preview_admin_catalog_shop_copy_v1'
          : 'apply_admin_catalog_shop_copy_v1',
        {
          p_employee_id: principal.employeeId,
          p_source_shop_id: copy.data.sourceShopId,
          p_target_shop_id: copy.data.targetShopId,
          p_target_draft_id: copy.data.targetDraftId,
          p_source_publish_version: copy.data.expectedSourcePublishVersion,
          p_target_publish_version: copy.data.expectedTargetPublishVersion,
          p_target_draft_revision: copy.data.expectedTargetDraftRevision,
          p_domains: copy.data.selectedDomains,
          ...(copy.data.type === 'catalog-copy.apply'
            ? {
                p_preview_fingerprint: copy.data.previewFingerprint,
                p_command_id: copy.data.commandId,
              }
            : {}),
        },
      );
      if (result['ok'] !== true && result['ok'] !== false) {
        sendJson(response, 502, { error: 'backend_contract_invalid' });
        return;
      }
      sendJson(response, result['ok'] === true ? 200 : 409, result);
      return;
    }
    const parsed = catalogCommandSchema.safeParse(rawCommand);
    if (!parsed.success) {
      sendJson(response, 400, { error: 'invalid_catalog_request' });
      return;
    }

    const principal = await loadPrincipal(request, client, true);
    const command = parsed.data as unknown as CatalogCommand;

    switch (command.type) {
      case 'publish.direct': {
        requirePermission(principal, 'catalog.edit', command.shopId);
        requirePermission(principal, 'catalog.publish', command.shopId);
        const result = await client.rpc<CatalogDirectPublishResult>(
          'publish_admin_catalog_change_v1',
          {
            p_employee_id: principal.employeeId,
            p_shop_id: command.shopId,
            p_expected_version: command.expectedVersion,
            p_command_id: command.commandId,
            p_patch: command.patch,
          },
        );
        if (result.ok !== true && result.ok !== false) {
          sendJson(response, 502, { error: 'backend_contract_invalid' });
          return;
        }
        sendJson(response, 200, { ...result });
        return;
      }
      case 'draft.create':
        sendJson(response, 200, { ...(await service.createCatalogDraft(command, principal)) });
        return;
      case 'draft.resume':
        sendJson(response, 200, { ...(await resumeCatalogDraft(client, command, principal)) });
        return;
      case 'draft.save':
        sendJson(response, 200, { ...(await service.saveCatalogDraftChange(command, principal)) });
        return;
      case 'draft.publish': {
        const token = readAdminSessionToken(firstHeader(request.headers.cookie));
        if (!token) throw new AdminAuthError('session_required', 401);
        const context = await loadAdminSession(token, client);
        sendJson(response, 200, {
          ...(await executeCatalogPricePublish(client, context, command)),
        });
        return;
      }
      case 'availability.set':
        sendJson(response, 200, {
          ...(await service.setImmediateAvailability(command, principal)),
        });
        return;
      case 'availability.recurring.save':
        // Preserve existing rules; do not accept unexecutable unattended transitions.
        sendJson(response, 409, { ok: false, code: 'scheduler_unavailable' });
        return;
      case 'version.restore':
        sendJson(response, 200, { ...(await service.restoreCatalogVersion(command, principal)) });
        return;
      case 'draft.schedule':
        // The Vercel Free deployment has no verified unattended scheduler.
        sendJson(response, 409, { ok: false, code: 'scheduler_unavailable' });
        return;
      case 'schedule.cancel':
        sendJson(response, 200, {
          ...(await service.cancelScheduledCatalogChange(command, principal)),
        });
        return;
    }
  } catch (error) {
    handleFailure(response, error);
  }
}
