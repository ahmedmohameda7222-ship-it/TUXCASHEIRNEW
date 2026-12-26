import { ExternalLink, Phone, RefreshCw, ShieldCheck } from 'lucide-react';
import type { WhatsAppAdminResponse } from '@tux/admin-contracts';
import { useState } from 'react';
import { useWhatsApp } from './useWhatsApp';

type ChannelStatus = Extract<WhatsAppAdminResponse, { view: 'channels' }>;
type HealthStatus = Extract<WhatsAppAdminResponse, { view: 'health' }>;
type ConnectionState = {
  label:
    | 'Checking connection'
    | 'Connection unavailable'
    | 'Not connected'
    | 'Needs attention'
    | 'Connected';
  tone: 'neutral' | 'warning' | 'success';
  description: string;
};

/** A saved number or provider ACK alone does not establish a working inbox. */
export function whatsappConnectionState(
  channels: ChannelStatus | undefined,
  health: HealthStatus | undefined,
  unavailable: boolean,
): ConnectionState {
  if (unavailable)
    return {
      label: 'Connection unavailable',
      tone: 'warning',
      description: 'Status could not be verified. Refresh to try again.',
    };
  if (!channels || !health)
    return {
      label: 'Checking connection',
      tone: 'neutral',
      description: 'Checking the active business number.',
    };
  const active = channels.rows.filter((channel) => channel.active);
  if (active.length > 1)
    return {
      label: 'Needs attention',
      tone: 'warning',
      description: 'More than one active number was found. TUX supports one verified number.',
    };
  if (!channels.configured || !health.configured || active.length !== 1)
    return {
      label: 'Not connected',
      tone: 'neutral',
      description: 'Connect your restaurant’s WhatsApp Business number to receive messages.',
    };
  if (health.state === 'STALE' || health.state === 'ERROR')
    return {
      label: 'Needs attention',
      tone: 'warning',
      description:
        'The provider connection is not currently verified. Check the setup and refresh.',
    };
  const verifiedAt = health.lastWebhookAt ? new Date(health.lastWebhookAt) : null;
  if (health.state === 'HEALTHY' && verifiedAt && !Number.isNaN(verifiedAt.getTime()))
    return {
      label: 'Connected',
      tone: 'success',
      description: `Webhook verified ${verifiedAt.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' })}. Workers reply from Operations.`,
    };
  return {
    label: 'Not connected',
    tone: 'neutral',
    description: 'Number configured. Waiting for verified activity from Meta.',
  };
}

export function WhatsAppConnection({ shopId, canManage }: { shopId: string; canManage: boolean }) {
  const channels = useWhatsApp(shopId, 'channels');
  const health = useWhatsApp(shopId, 'health');
  const [setupOpen, setSetupOpen] = useState(false);
  const status = whatsappConnectionState(
    channels.data,
    health.data,
    channels.isError || health.isError,
  );
  const activeNumbers = channels.data?.rows.filter((channel) => channel.active) ?? [];
  const number = activeNumbers.length === 1 ? activeNumbers[0]?.maskedBusinessPhone : null;
  const mayManage = canManage && channels.data?.canManage !== false;
  const refreshing = channels.isFetching || health.isFetching;
  const manageLabel = status.label === 'Connected' ? 'Manage connection' : 'Connect WhatsApp';

  function refresh() {
    void Promise.all([channels.refetch(), health.refetch()]);
  }

  return (
    <section className="admin-wa-connection" aria-label="WhatsApp connection">
      <div className="admin-wa-connection__summary">
        <div className="admin-wa-connection__icon" aria-hidden="true">
          <Phone size={20} />
        </div>
        <div className="admin-wa-connection__body">
          <div className="admin-wa-connection__title">
            <h2>Business number</h2>
            <span className="admin-wa-status" data-tone={status.tone} role="status">
              {status.label}
            </span>
          </div>
          {number ? (
            <strong className="admin-wa-number" dir="ltr">
              {number}
            </strong>
          ) : null}
          <p>{status.description}</p>
        </div>
        <div className="admin-wa-connection__actions">
          {mayManage ? (
            <button
              type="button"
              className={
                status.label === 'Connected' ? 'admin-secondary-button' : 'admin-primary-button'
              }
              onClick={() => setSetupOpen(!setupOpen)}
              aria-expanded={setupOpen}
              aria-controls="whatsapp-setup"
            >
              {setupOpen ? 'Close setup' : manageLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="admin-icon-button"
            aria-label="Refresh connection status"
            title="Refresh connection status"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      {mayManage && setupOpen ? (
        <section
          id="whatsapp-setup"
          className="admin-wa-setup"
          aria-label="Connect your business number"
        >
          <h3>Connect your business number</h3>
          <p>
            Connection is completed through Meta. TUX does not collect a password, token or
            verification code here.
          </p>
          <ol>
            <li>
              Open WhatsApp Manager and sign in to the restaurant’s authorized Meta business
              account.
            </li>
            <li>
              Choose Meta’s supported onboarding flow to keep your existing WhatsApp Business number
              and app. If coexistence is unavailable, stop before migrating or deleting the current
              account.
            </li>
            <li>
              Complete secure server configuration for the verified number, then send a test message
              to the restaurant and refresh this status.
            </li>
          </ol>
          <div className="admin-wa-setup__links">
            <a
              href="https://business.facebook.com/wa/manage/"
              target="_blank"
              rel="noopener noreferrer"
              className="admin-secondary-button"
            >
              Open WhatsApp Manager <ExternalLink size={16} aria-hidden="true" />
            </a>
            <a
              href="https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users"
              target="_blank"
              rel="noopener noreferrer"
            >
              Official setup guide <ExternalLink size={14} aria-hidden="true" />
            </a>
          </div>
          <p className="admin-wa-setup__notice">
            <ShieldCheck size={18} aria-hidden="true" /> Manual replies only. No automatic messages,
            paid templates or billing setup are started here.
          </p>
        </section>
      ) : null}
    </section>
  );
}
