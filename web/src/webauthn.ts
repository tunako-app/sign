import type { Api } from '@tunako/react';

const b64 = (s: string) => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0)).buffer;
};
const enc = (b: ArrayBuffer | null) =>
  b
    ? btoa(String.fromCharCode(...new Uint8Array(b)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    : null;

/**
 * Asks ID for a passkey confirmation of one purpose and returns the elevated token (valid five minutes): ID gives the
 * WebAuthn options, the browser asks the person, ID checks the answer (`openapi/id.yaml`, Step-up).
 */
export async function stepUp(id: Api, purpose: string): Promise<string> {
  const begin = await id.post<{ stepUpId: string; options: Record<string, unknown> }>('/api/me/step-up', {
    purpose,
  });
  const o = begin.options as {
    challenge: string;
    allowCredentials?: Array<{ id: string; type: string }>;
    publicKey?: unknown;
  };
  const pk = (o.publicKey ?? o) as typeof o;
  const options = {
    ...pk,
    challenge: b64(pk.challenge),
    allowCredentials: pk.allowCredentials?.map((c) => ({ ...c, id: b64(c.id) })),
  } as PublicKeyCredentialRequestOptions;
  const cred = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Confirmation annulée.');
  const r = cred.response as AuthenticatorAssertionResponse;
  const credential = {
    id: cred.id,
    rawId: enc(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: enc(r.clientDataJSON),
      authenticatorData: enc(r.authenticatorData),
      signature: enc(r.signature),
      userHandle: enc(r.userHandle),
    },
  };
  const done = await id.post<{ token: string }>('/api/me/step-up/verify', {
    stepUpId: begin.stepUpId,
    credential,
  });
  return done.token;
}
