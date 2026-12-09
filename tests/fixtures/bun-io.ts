/**
 * Typed boundary between Bun's test-server/child-process values and DOM types.
 *
 * Bun serves string and Uint8Array bodies, but DOM's BodyInit only types
 * ArrayBuffer-backed views (Uint8Array<ArrayBuffer>), while Bun's file and
 * bundle APIs return Uint8Array<ArrayBufferLike>. The runtime accepts both.
 */
export function assetBody(asset: string | Uint8Array | null | undefined): BodyInit | null {
  return (asset ?? null) as BodyInit | null;
}
