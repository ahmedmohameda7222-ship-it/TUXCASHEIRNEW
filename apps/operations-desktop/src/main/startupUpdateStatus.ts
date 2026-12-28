import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StartupUpdateStatus } from './startupUpdater';

export function startupUpdateNotice(
  status: StartupUpdateStatus,
): { title: string; body: string } | null {
  const title = 'TUX Operations update · تحديث النظام';
  const notice = (body: string) => ({ title, body });
  switch (status) {
    case 'DEFERRED_OPEN_DAY':
      return notice(
        'Finish and reconcile the open day, sync, then reopen TUX. أنهِ اليوم المفتوح والمزامنة ثم افتح التطبيق من جديد.',
      );
    case 'DEFERRED_WORKER_SESSION':
      return notice(
        'Sign out and sync before reopening TUX. سجّل الخروج وأكمل المزامنة قبل إعادة فتح التطبيق.',
      );
    case 'DEFERRED_PENDING_SYNC':
      return notice(
        'Pending work is safe. Complete sync, then reopen TUX. أكمل مزامنة البيانات ثم أعد فتح التطبيق.',
      );
    case 'DEFERRED_ORDER_DRAFT':
    case 'DEFERRED_PARKED_DRAFT':
    case 'DEFERRED_WHATSAPP_DRAFT':
      return notice(
        'Saved drafts are protected. Finish them before reopening TUX. أكمل المسودات المحفوظة ثم أعد فتح التطبيق.',
      );
    case 'DEFERRED_LOCAL_SETTINGS':
      return notice(
        'Sync saved changes, then reopen TUX. أكمِل مزامنة التغييرات ثم أعد فتح التطبيق.',
      );
    case 'DEFERRED_UNKNOWN':
      return notice(
        'Update deferred to protect local work. No data was removed. تم تأجيل التحديث لحماية البيانات المحلية.',
      );
    case 'OFFLINE':
    case 'MANIFEST_UNAVAILABLE':
      return notice(
        'Could not check for updates. Reconnect and reopen TUX; current work remains available. تعذّر التحقق من التحديث؛ أعد الاتصال وافتح التطبيق.',
      );
    case 'MANIFEST_INVALID':
      return notice(
        'Update verification failed. Current version remains available. تعذّر التحقق من سلامة التحديث.',
      );
    case 'DOWNLOAD_FAILED':
      return notice(
        'Download incomplete. Reconnect and reopen TUX to retry. لم يكتمل التنزيل؛ أعد الاتصال وافتح التطبيق.',
      );
    case 'BACKUP_FAILED':
      return notice(
        'Update deferred because the local backup could not be verified. No data was removed. تم تأجيل التحديث لحماية البيانات.',
      );
    case 'ATTEMPT_ALREADY_RECORDED':
    case 'INSTALL_FAILED':
      return notice(
        'An installation needs attention. Contact support; do not uninstall or delete local data. يحتاج التحديث للمراجعة؛ لا تحذف التطبيق أو البيانات.',
      );
    default:
      return null;
  }
}

/** Latest typed result only: never write raw network errors, user identity,
 * business data, file paths, URLs, credentials or manifest content. */
export async function writeStartupUpdateDiagnostic(
  directory: string,
  currentVersion: string,
  status: StartupUpdateStatus,
): Promise<void> {
  const version = /^\d{1,7}\.\d{1,7}\.\d{1,7}$/.test(currentVersion) ? currentVersion : 'unknown';
  const destination = join(directory, 'startup-status.json');
  const temporary = destination + '.part';
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(
      temporary,
      JSON.stringify({ version, status, checkedAt: new Date().toISOString() }) + '\n',
      { mode: 0o600 },
    );
    await rename(temporary, destination);
  } catch {
    // Diagnostic failure must not block opening or updating Operations.
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
