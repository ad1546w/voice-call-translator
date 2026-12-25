import type { AppConfig } from '../config.js';

export interface PlaceCallResult {
  callSid: string;
  status: string;
}

function xmlEscape(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getAuthHeader(config: AppConfig): string {
  const token = Buffer.from(
    `${config.twilio.accountSid}:${config.twilio.authToken}`,
    'utf8',
  ).toString('base64');
  return `Basic ${token}`;
}

/**
 * Initiates a real PSTN outbound phone call via Twilio REST API.
 */
export async function placeOutboundCall(params: {
  config: AppConfig;
  callId: string;
  toPhoneNumber: string;
  fromCallerId?: string;
}): Promise<PlaceCallResult> {
  const { config, callId, toPhoneNumber, fromCallerId } = params;
  const { accountSid, authToken, phoneNumber, verifiedCallerId } = config.twilio;
  const effectiveFrom = (fromCallerId || verifiedCallerId || phoneNumber || '').trim();

  if (!accountSid || !authToken || !effectiveFrom) {
    throw new Error(
      'Twilio credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER / TWILIO_VERIFIED_CALLER_ID) are missing in .env',
    );
  }

  if (
    config.publicHost.startsWith('localhost') ||
    config.publicHost.startsWith('127.0.0.1')
  ) {
    throw new Error(
      'PUBLIC_HOST must be a public HTTPS domain (e.g. via ngrok or cloudflared) so Twilio can reach your server',
    );
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`;
  const voiceUrl = `https://${config.publicHost}/twilio/voice?callId=${encodeURIComponent(callId)}`;
  const statusUrl = `https://${config.publicHost}/twilio/status?callId=${encodeURIComponent(callId)}`;

  const body = new URLSearchParams({
    To: toPhoneNumber,
    From: effectiveFrom,
    Url: voiceUrl,
    Method: 'POST',
    StatusCallback: statusUrl,
    StatusCallbackMethod: 'POST',
  });
  body.append('StatusCallbackEvent', 'initiated');
  body.append('StatusCallbackEvent', 'ringing');
  body.append('StatusCallbackEvent', 'answered');
  body.append('StatusCallbackEvent', 'completed');

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: getAuthHeader(config),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const errMessage = data.message ? String(data.message) : `HTTP ${res.status}`;
    throw new Error(`Twilio call failed: ${errMessage}`);
  }

  return {
    callSid: String(data.sid || ''),
    status: String(data.status || 'queued'),
  };
}

/**
 * Terminates an active Twilio call.
 */
export async function hangupTwilioCall(params: {
  config: AppConfig;
  callSid: string;
}): Promise<void> {
  const { config, callSid } = params;
  if (!callSid || !config.twilio.accountSid || !config.twilio.authToken) {
    return;
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.twilio.accountSid)}/Calls/${encodeURIComponent(callSid)}.json`;
  const body = new URLSearchParams({ Status: 'completed' });

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: getAuthHeader(config),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn(`[Twilio] Failed to hang up call ${callSid}: ${res.status} ${text}`);
  }
}

/**
 * Lists verified personal phone numbers (Outgoing Caller IDs) registered in Twilio.
 */
export async function listVerifiedCallerIds(
  config: AppConfig,
): Promise<Array<{ phoneNumber: string; friendlyName: string }>> {
  const { accountSid, authToken } = config.twilio;
  if (!accountSid || !authToken) return [];

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/OutgoingCallerIds.json`;
  const res = await fetch(endpoint, {
    headers: { Authorization: getAuthHeader(config) },
  });
  if (!res.ok) return [];

  const data = (await res.json()) as {
    outgoing_caller_ids?: Array<{
      phone_number?: string;
      friendly_name?: string;
    }>;
  };
  return (data.outgoing_caller_ids || [])
    .filter((item) => Boolean(item.phone_number))
    .map((item) => ({
      phoneNumber: String(item.phone_number),
      friendlyName: String(item.friendly_name || item.phone_number),
    }));
}

/**
 * Generates bidirectional TwiML (<Connect><Stream>) so Twilio streams remote audio in
 * and plays translated outbound audio back to the remote callee.
 */
export function buildConnectStreamTwiml(publicHost: string, callId: string): string {
  const streamUrl = `wss://${publicHost}/ws/twilio/${encodeURIComponent(callId)}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <Stream url="${xmlEscape(streamUrl)}" />`,
    '  </Connect>',
    '</Response>',
  ].join('\n');
}
