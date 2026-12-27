/** A revision-driven read can publish CACHED and SYNCED snapshots before its
 * returned promise settles. Those publications are not separate authority:
 * the controller must accept only the fenced returned result. Mutation
 * receipts are applied explicitly, never inferred from competing snapshots. */
export function createInboxProjectionFence() {
  let reads = 0;
  let action = false;
  let revision = 0;
  return {
    revision: () => revision,
    canPublish: () => reads === 0 && !action,
    canRead: () => !action && reads === 0,
    beginRead() {
      const current = revision;
      reads++;
      let finished = false;
      return {
        isCurrent: () => current === revision && !action,
        finish() {
          if (!finished) {
            finished = true;
            reads--;
          }
        },
      };
    },
    beginAction(): boolean {
      if (action) return false;
      action = true;
      revision++;
      return true;
    },
    finishAction() {
      action = false;
      revision++;
    },
  };
}
