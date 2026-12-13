// eslint-disable-next-line node/prefer-global/buffer
const Buffer = globalThis.Buffer as typeof import("node:buffer").Buffer | undefined;

/** Shared low bytes of the current synchronous physical line scan. */
export class ScratchView {
  static bytes: Uint8Array;
  static words: Uint32Array;

  static prepare(sourceLength: number): number {
    const wordLimit = sourceLength + 31 & ~31;
    if (!this.bytes || this.bytes.length < wordLimit) {
      this.bytes = this.allocate(wordLimit);
      this.words = new Uint32Array(this.bytes.buffer, this.bytes.byteOffset, wordLimit >>> 2);
    }
    for (let i = 1; i <= 8; i++) {
      this.words[(wordLimit >>> 2) - i] = 0x20202020;
    }
    return wordLimit;
  }

  static allocate = Buffer
    ? (length: number) => Buffer.allocUnsafeSlow(length)
    : (length: number) => new Uint8Array(length);

  static write = Buffer
    ? (source: string) => (this.bytes as InstanceType<typeof Buffer>).write(source, "latin1")
    : (source: string) => {
      const bytes = this.bytes;
      const words = this.words;
      const length = source.length;
      const limit = (length >>> 2) & ~1;
      let offset = 0;
      for (let index = 0; index < limit; index += 2, offset += 8) {
        /* eslint-disable style/no-multi-spaces */
        words[index] =
          source.charCodeAt(offset)     & 0xFF        |
         (source.charCodeAt(offset + 1) & 0xFF) << 8  |
         (source.charCodeAt(offset + 2) & 0xFF) << 16 |
          source.charCodeAt(offset + 3)         << 24;
        words[index + 1] =
          source.charCodeAt(offset + 4) & 0xFF        |
         (source.charCodeAt(offset + 5) & 0xFF) << 8  |
         (source.charCodeAt(offset + 6) & 0xFF) << 16 |
          source.charCodeAt(offset + 7)         << 24;
        /* eslint-enable style/no-multi-spaces */
      }
      while (offset < length) {
        bytes[offset] = source.charCodeAt(offset++);
      }
    };
}
