import crypto from 'node:crypto';

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  project_id?: string;
  token_uri?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Parses a Google Cloud Service Account JSON string (raw JSON or base64-encoded JSON).
 */
export function parseServiceAccountJson(raw: string): ServiceAccountCredentials {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('VERTEX_SERVICE_ACCOUNT_JSON is empty');
  }

  let jsonText = trimmed;
  if (!trimmed.startsWith('{')) {
    try {
      jsonText = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    } catch {
      // fall through to JSON.parse error
    }
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `Invalid VERTEX_SERVICE_ACCOUNT_JSON (must be valid JSON or base64 JSON): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const clientEmail = String(parsed.client_email || '').trim();
  // Normalize literal "\\n" sequences that sometimes happen in single-line env vars
  const privateKey = String(parsed.private_key || '').replace(/\\n/g, '\n').trim();
  const projectId = parsed.project_id ? String(parsed.project_id).trim() : undefined;
  const tokenUri = parsed.token_uri
    ? String(parsed.token_uri).trim()
    : 'https://oauth2.googleapis.com/token';

  if (!clientEmail || !privateKey) {
    throw new Error(
      'VERTEX_SERVICE_ACCOUNT_JSON must contain client_email and private_key',
    );
  }

  return {
    client_email: clientEmail,
    private_key: privateKey,
    project_id: projectId,
    token_uri: tokenUri,
  };
}

/**
 * Signs an RS256 JWT assertion for Google OAuth2 Service Account token exchange.
 */
export function createSignedServiceAccountJwt(
  creds: ServiceAccountCredentials,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.private_key));
  return `${signingInput}.${signature}`;
}

/**
 * Obtains (and caches) a Google Cloud OAuth2 Bearer access token for Vertex AI.
 */
export async function getVertexAccessToken(
  creds: ServiceAccountCredentials,
): Promise<string> {
  const cacheKey = `${creds.client_email}:${creds.project_id || ''}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 5 * 60 * 1000) {
    return cached.accessToken;
  }

  const assertion = createSignedServiceAccountJwt(creds);
  const tokenEndpoint = creds.token_uri || 'https://oauth2.googleapis.com/token';
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== 'string') {
    const errMsg = data.error_description
      ? String(data.error_description)
      : JSON.stringify(data);
    throw new Error(`Vertex AI OAuth token exchange failed: ${errMsg}`);
  }

  const expiresInSec = Number(data.expires_in || 3600);
  const accessToken = data.access_token;
  tokenCache.set(cacheKey, {
    accessToken,
    expiresAtMs: Date.now() + expiresInSec * 1000,
  });

  return accessToken;
}

/**
 * Builds the canonical Vertex AI model resource path required by LlmBidiService.
 */
export function buildVertexModelResourceName(params: {
  projectId: string;
  location: string;
  modelId: string;
}): string {
  const cleanModel = params.modelId.replace(/^models\//, '').trim();
  if (cleanModel.startsWith('projects/')) {
    return cleanModel;
  }
  return `projects/${params.projectId}/locations/${params.location}/publishers/google/models/${cleanModel}`;
}
