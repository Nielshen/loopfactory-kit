import { describe, expect, test } from 'bun:test';
import { assertionJson, creationOptions, fromBase64url, requestOptions, toBase64url } from './webauthn';

const bytes = (buffer: ArrayBuffer | ArrayBufferView) => [...new Uint8Array(buffer instanceof ArrayBuffer ? buffer : buffer.buffer)];

describe('WebAuthn JSON', () => {
  test('base64url both ways, without padding', () => {
    const data = new Uint8Array([0, 251, 255, 62, 63, 1]).buffer;
    const text = toBase64url(data);
    expect(text).toBe('APv_Pj8B');
    expect(bytes(fromBase64url(text))).toEqual(bytes(data));
  });

  test('request options from Zitadel become buffers', () => {
    const options = requestOptions({ publicKey: { challenge: 'AQI', rpId: 'localhost', allowCredentials: [{ type: 'public-key', id: 'AwQ' }], userVerification: 'required' } });
    expect(bytes(options.challenge as ArrayBuffer)).toEqual([1, 2]);
    expect(bytes(options.allowCredentials?.[0]?.id as ArrayBuffer)).toEqual([3, 4]);
    expect(options.rpId).toBe('localhost');
  });

  test('creation options decode the challenge and the user id', () => {
    const options = creationOptions({ publicKey: { challenge: 'AQI', rp: { id: 'localhost', name: 'x' }, user: { id: 'BQY', name: 'anna' }, excludeCredentials: [{ type: 'public-key', id: 'Bw' }] } });
    expect(bytes(options.user.id as ArrayBuffer)).toEqual([5, 6]);
    expect(bytes(options.excludeCredentials?.[0]?.id as ArrayBuffer)).toEqual([7]);
    expect(options.user.name).toBe('anna');
  });

  test('an assertion goes back as base64url JSON', () => {
    const b = (...n: number[]) => new Uint8Array(n).buffer;
    const credential = {
      id: 'cred',
      rawId: b(1),
      type: 'public-key',
      response: { authenticatorData: b(2), clientDataJSON: b(3), signature: b(4), userHandle: null },
    } as unknown as PublicKeyCredential;
    expect(assertionJson(credential)).toEqual({
      id: 'cred',
      rawId: 'AQ',
      type: 'public-key',
      response: { authenticatorData: 'Ag', clientDataJSON: 'Aw', signature: 'BA', userHandle: null },
    });
  });
});
