import { afterEach, describe, expect, it, vi } from "vitest";
import { createUuid, installCryptoRandomUuidPolyfill } from "./uuid";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("uuid helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("createUuid generates RFC 4122 v4 UUIDs via getRandomValues when randomUUID is missing", () => {
    const mockCrypto = {
      getRandomValues(array: Uint8Array) {
        for (let i = 0; i < array.length; i++) array[i] = (i * 37 + 11) & 0xff;
        return array;
      },
    } as unknown as Crypto;
    vi.stubGlobal("crypto", mockCrypto);

    const id = createUuid();
    expect(id).toMatch(UUID_V4_RE);
  });

  it("createUuid falls back to Math.random when crypto is undefined", () => {
    vi.stubGlobal("crypto", undefined);

    const id = createUuid();
    expect(id).toMatch(UUID_V4_RE);
  });

  it("installCryptoRandomUuidPolyfill installs working randomUUID without recursion on plain HTTP crypto", () => {
    const mockCrypto = {
      getRandomValues(array: Uint8Array) {
        for (let i = 0; i < array.length; i++) array[i] = (i * 53 + 7) & 0xff;
        return array;
      },
    } as unknown as Crypto;
    vi.stubGlobal("crypto", mockCrypto);

    expect(installCryptoRandomUuidPolyfill(mockCrypto)).toBe(true);
    expect(typeof mockCrypto.randomUUID).toBe("function");
    expect(mockCrypto.randomUUID()).toMatch(UUID_V4_RE);
    expect(createUuid()).toMatch(UUID_V4_RE);
  });

  it("installCryptoRandomUuidPolyfill returns false and keeps native randomUUID untouched", () => {
    const nativeRandomUuid = vi.fn(() => "11111111-1111-4111-8111-111111111111" as const);
    const mockCrypto = {
      randomUUID: nativeRandomUuid,
      getRandomValues: (array: Uint8Array) => array,
    } as unknown as Crypto;

    expect(installCryptoRandomUuidPolyfill(mockCrypto)).toBe(false);
    expect(mockCrypto.randomUUID).toBe(nativeRandomUuid);
    expect(mockCrypto.randomUUID()).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("installCryptoRandomUuidPolyfill falls back to prototype when instance is non-extensible", () => {
    const proto: Record<string, unknown> = {};
    const instance = Object.create(proto) as Crypto;
    Object.defineProperty(instance, "getRandomValues", {
      value(array: Uint8Array) {
        for (let i = 0; i < array.length; i++) array[i] = (i + 3) & 0xff;
        return array;
      },
      enumerable: true,
    });
    Object.preventExtensions(instance);

    expect(installCryptoRandomUuidPolyfill(instance)).toBe(true);
    expect(typeof instance.randomUUID).toBe("function");
    expect(instance.randomUUID()).toMatch(UUID_V4_RE);
  });

  it("installCryptoRandomUuidPolyfill returns false safely when neither instance nor prototype is extensible", () => {
    const proto = Object.freeze({});
    const instance = Object.create(proto) as Crypto;
    Object.preventExtensions(instance);

    expect(installCryptoRandomUuidPolyfill(instance)).toBe(false);
    expect(installCryptoRandomUuidPolyfill(undefined)).toBe(false);
  });
});
