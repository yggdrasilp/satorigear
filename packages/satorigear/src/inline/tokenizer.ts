import { ScratchView } from "../block/scratch.ts";
import { Character } from "../constants/character.ts";
import { emptyArray } from "../primitives.ts";
import { findPatternEnd } from "../profile/utils.ts";
import type { InlineTokenStream } from "./tokens.ts";

export interface InlineScanRule {
  marker: number;
  scan: (source: string, start: number, tokens: number[]) => number;
}

export type InlineTokenizer = (
  source: string,
  hasPaddedLineFeed: boolean,
  // One physical base or pairs of physical delta and exclusive logical end.
  mapping?: number | readonly number[],
) => InlineTokenStream;

const cacheMasks = new Map<string, Uint8Array>();

function createMasks(chars: string): Uint8Array {
  let masks = cacheMasks.get(chars);
  if (masks) {
    return masks;
  }
  // Bit 1 represents the earlier byte of the pair, bit 0 the later byte.
  masks = new Uint8Array(65536);
  const row = new Uint8Array(256).fill(1);
  for (let i = 0; i < chars.length; i++) {
    const marker = chars.charCodeAt(i);
    masks[marker] = 2;
    row[marker] = 3;
  }
  for (let size = 256; size < masks.length; size *= 2) {
    masks.copyWithin(size, 0, size);
  }
  for (let i = 0; i < chars.length; i++) {
    masks.set(row, chars.charCodeAt(i) << 8);
  }
  cacheMasks.set(chars, masks);
  return masks;
}

export function findMarkerRunEnd(source: string, start: number, marker: number): number {
  let end = start + 1;
  while (source.charCodeAt(end) === marker) {
    end++;
  }
  return end;
}

export function findClosingRunEnd(source: string, start: number, width: number, marker: string, code: number): number {
  let close = source.indexOf(marker, start);
  while (close >= 0) {
    const end = findMarkerRunEnd(source, close, code);
    if (end - close === width) {
      return end;
    }
    close = source.indexOf(marker, end);
  }
  return -1;
}

export function findLineEndingEnd(source: string, start: number): number {
  let next = start + 1;
  if (source.charCodeAt(start) === Character.CarriageReturn && source.charCodeAt(next) === Character.LineFeed) {
    next++;
  }
  while (source.charCodeAt(next) === Character.Space) {
    next++;
  }
  return next;
}

/** The first source byte occupies bit 31, so clz32 gives the offset within the group. */
function createBitmap(words: Uint32Array, masks: Uint8Array, word: number): number {
  const word0 = words[word];
  const word1 = words[word | 1];
  const word2 = words[word | 2];
  const word3 = words[word | 3];
  return (
    (masks[word0 & 0xffff] << 2 | masks[word0 >>> 16]) << 28 |
    (masks[word1 & 0xffff] << 2 | masks[word1 >>> 16]) << 24 |
    (masks[word2 & 0xffff] << 2 | masks[word2 >>> 16]) << 20 |
    (masks[word3 & 0xffff] << 2 | masks[word3 >>> 16]) << 16
  );
}

function tokenizeLatin1(
  scanners: InlineScanRule["scan"][],
  masks: Uint8Array,
  source: string,
  mapping: number | readonly number[],
): InlineTokenStream {
  const words = ScratchView.words;
  const contiguous = typeof mapping === "number";
  let base = contiguous ? mapping : mapping[0];
  let end = contiguous ? source.length : mapping[1];
  let offset = 0;
  let tokens: number[] | undefined;
  for (let index = 2; ; index += 2) {
    const limit = base + end;
    const wordLimit = limit + 3 >>> 2;
    groups: for (let cursor = base + offset; cursor < limit;) {
      let word = cursor >>> 2 & ~3;
      let bits: number;
      let mask = -1 >>> (cursor & 15);
      do {
        bits = createBitmap(words, masks, word) & mask;
        mask = -1;
      }
      while (!bits && (word += 4) < wordLimit);
      if (!bits) {
        break;
      }
      const group = word << 2;
      const groupEnd = group + 16;
      do {
        const markerOffset = group + Math.clz32(bits) - base;
        if (markerOffset >= end) {
          break groups;
        }
        const scan = scanners[source.charCodeAt(markerOffset)];
        const next = scan?.(source, markerOffset, tokens ??= []) ?? markerOffset;
        offset = next > markerOffset ? next : markerOffset + 1;
        cursor = base + offset;
        if (cursor >= groupEnd) {
          continue groups;
        }
        bits &= -1 >>> (cursor & 15);
      }
      while (bits);
      cursor = groupEnd;
    }
    if (contiguous || index >= mapping.length) {
      return tokens ?? emptyArray;
    }
    offset = Math.max(offset, end);
    base = mapping[index];
    end = mapping[index + 1];
  }
}

function createInlineTokenizer(
  boundaryFast: RegExp,
  boundarySlow: RegExp,
  scanners: InlineScanRule["scan"][],
  masks: Uint8Array | undefined,
): InlineTokenizer {
  return (source, hasPaddedLineFeed, mapping) => {
    if (masks && mapping !== void 0) {
      return tokenizeLatin1(scanners, masks, source, mapping);
    }
    const boundary = hasPaddedLineFeed ? boundarySlow : boundaryFast;
    let tokens: number[] | undefined;
    for (let cursor = 0; cursor < source.length;) {
      const offset = findPatternEnd(source, cursor, boundary) - 1;
      if (offset < 0) {
        break;
      }
      const scan = scanners[source.charCodeAt(offset)];
      const end = scan?.(source, offset, tokens ??= []) ?? offset;
      cursor = end > offset ? end : offset + 1;
    }
    return tokens ?? emptyArray;
  };
}

function generateInlineTokenizer(
  boundaryFast: RegExp,
  boundarySlow: RegExp,
  scanners: InlineScanRule["scan"][],
  masks: Uint8Array | undefined,
  codes: number[],
): InlineTokenizer {
  const bindings: Record<string, unknown> = {
    b1: boundaryFast,
    b2: boundarySlow,
    cb: createBitmap,
    ea: emptyArray,
    ms: masks,
    pe: findPatternEnd,
    sv: ScratchView,
  };

  const cases: string[] = [];
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    const name = `s${index}`;
    bindings[name] = scanners[code];
    cases.push(`case ${code}:n=${name}(s,mo,t);break;`);
  }

  // Low-byte matches can alias markers, so dispatch checks the UTF-16 code unit.
  const dispatch = `if(t===ea)t=[];let n;switch(s.charCodeAt(mo)){${cases.join("")}default:n=mo}o=n>mo?n:mo+1;`;

  /**
   * Mirrors {@link tokenizeLatin1}.
   * Bitmap bounds are physical, but rules advance the logical offset across segments.
   */
  const scanBitmap = [
    `const l=b+e,wl=(l+3)>>>2;`,
    `g:for(let c=b+o;c<l;){let i=(c>>>2)&~3,bs,m=-1>>>(c&15);`,
    `do{bs=cb(w,ms,i)&m;m=-1}while(!bs&&(i+=4)<wl);`,
    `if(!bs)break;const g=i*4,ge=g+16;`,
    `do{const mo=g+Math.clz32(bs)-b;if(mo>=e)break g;`,
    dispatch,
    `c=b+o;if(c>=ge)continue g;bs&=-1>>>(c&15)}`,
    `while(bs);c=ge}`,
  ].join("");

  return Function(...Object.keys(bindings), [
    masks && [
      // Keep segmented scanning separate so V8 can inline more scanner calls on the contiguous path.
      `function sg(s,mp){`,
      `const w=sv.words;let t=ea,o=0;`,
      `for(let i=0;i<mp.length;i+=2){`,
      `const b=mp[i],e=mp[i+1];if(o>=e)continue;`,
      scanBitmap,
      `o=Math.max(o,e)}return t}`,
    ].join(""),
    `return(s,hp,mp)=>{let t=ea,o=0;`,
    masks && [
      `if(mp!==void 0){`,
      `if(typeof mp!=="number")return sg(s,mp);`,
      `const w=sv.words,b=mp,e=s.length;`,
      scanBitmap,
      `return t}`,
    ].join(""),
    `const b0=hp?b2:b1;while(o<s.length){`,
    `const mo=pe(s,o,b0)-1;if(mo<0)break;`,
    dispatch,
    `}return t}`,
  ].join(""))(...Object.values(bindings));
}

// eslint-disable-next-line ts/no-use-before-define
export { create as createInlineTokenizer };

function create(rules: readonly InlineScanRule[], scanAllLineFeeds?: boolean): InlineTokenizer {
  const scanners: InlineScanRule["scan"][] = [];
  const codes: number[] = [];
  for (const rule of rules) {
    const code = rule.marker;
    const previous = scanners[code];
    scanners[code] = previous === void 0
      ? rule.scan
      : (source, start, tokens) => {
        const end = previous(source, start, tokens);
        return end > start ? end : rule.scan(source, start, tokens);
      };
    if (previous === void 0) {
      codes.push(code);
    }
  }

  const markers = scanAllLineFeeds ? codes.slice() : codes.filter((code) => code !== Character.LineFeed);
  const chars = String.fromCharCode(...markers.sort((a, b) => a - b));
  const masks = ScratchView.supports && codes.every((code) => code >= 0 && code <= 0xff)
    ? createMasks(chars)
    : void 0;

  const boundaries = chars.replaceAll(/[\\\]-]/g, "\\$&");
  // Lookaround keeps V8 off the character-class scan. Only a whitespace-adjacent break uses it.
  const boundaryFast = new RegExp(`[${boundaries}]`, "g");
  const boundarySlow = scanAllLineFeeds ? boundaryFast : (
    // With default breaks, only a whitespace-adjacent LF needs a token.
    new RegExp(`[${boundaries}]|\\n(?:(?<=[ \\t]\\n)|(?= ))`, "g")
  );

  try {
    return generateInlineTokenizer(boundaryFast, boundarySlow, scanners, masks, codes);
  }
  catch {
    return createInlineTokenizer(boundaryFast, boundarySlow, scanners, masks);
  }
}
