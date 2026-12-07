import { InlineKind, InlineRole } from "../constants/inline.ts";
import { emptyArray } from "../primitives.ts";
import { boundaryAfter, boundaryBefore, BoundaryFlag } from "./boundary.ts";
import {
  inlineTokenCount,
  inlineTokenEnd,
  InlineTokenField,
  inlineTokenKind,
  inlineTokenStart,
  type InlineTokenStream,
  writeInlineToken,
} from "./tokens.ts";
import type { SourceSpan } from "../source-view.ts";

interface BaseDelimiterConfig {
  token: InlineKind;
  double?: InlineKind;
  allowIntraword?: boolean;
}

export type DelimiterConfig = BaseDelimiterConfig & (
  | {
    single: InlineKind;
    pairing: { kind: "partial"; ruleOfThree?: boolean };
  }
  | {
    single?: InlineKind;
    pairing: { kind: "whole" };
  }
);

export interface ResolvedDelimiterConfig {
  single?: InlineKind;
  double?: InlineKind;
  allowIntraword: boolean;
  matchWholeRun: boolean;
  ruleOfThree: boolean;
  cjk: boolean;
  bottomSlotBase: number;
}

interface DelimiterRun {
  tokenIndex: number;
  config: ResolvedDelimiterConfig;
  start: number;
  remaining: number;
  lengthMod3: number;
  canOpen: boolean;
  canClose: boolean;
}

interface DelimiterReplacement extends SourceSpan {
  kind: InlineKind;
}

const delimiterPunctuationMask = BoundaryFlag.Punctuation | BoundaryFlag.Symbol;

function canPair(opener: DelimiterRun, closer: DelimiterRun): boolean {
  if (closer.config.matchWholeRun) {
    return opener.remaining === closer.remaining;
  }
  if (closer.config.ruleOfThree && (opener.canClose || closer.canOpen)) {
    // Modulo 1 and 2 are the only pair whose sum is divisible by 3 without both being multiples of 3.
    return opener.lengthMod3 + closer.lengthMod3 !== 3;
  }
  return true;
}

export class DelimiterStack {
  #replacements?: DelimiterReplacement[][];
  readonly #runs: DelimiterRun[] = [];

  add(source: string, tokens: InlineTokenStream, tokenIndex: number, config: ResolvedDelimiterConfig): void {
    const offset = inlineTokenStart(tokens, tokenIndex);
    const end = inlineTokenEnd(tokens, tokenIndex);
    const length = end - offset;
    if (config.matchWholeRun && (length > 2 || !(length === 1 ? config.single : config.double))) {
      return;
    }
    const before = boundaryBefore(source, offset, config.cjk);
    const after = boundaryAfter(source, end, config.cjk);
    const beforeSpace = (before & BoundaryFlag.Whitespace) !== 0;
    const afterSpace = (after & BoundaryFlag.Whitespace) !== 0;
    let canOpen: boolean;
    let canClose: boolean;
    if (beforeSpace || afterSpace) {
      canOpen = !afterSpace;
      canClose = !beforeSpace;
    }
    else {
      const beforePunctuation = (before & delimiterPunctuationMask) !== 0;
      const afterPunctuation = (after & delimiterPunctuationMask) !== 0;
      if (!config.allowIntraword) {
        canOpen = beforePunctuation;
        canClose = afterPunctuation;
      }
      else {
        const adjacentCJK = config.cjk && (
          before & (BoundaryFlag.CJK | BoundaryFlag.IdeoVs) | after & BoundaryFlag.CJK
        ) !== 0;
        canOpen = !afterPunctuation || beforePunctuation || adjacentCJK;
        canClose = !beforePunctuation || afterPunctuation || adjacentCJK;
      }
    }
    if (canOpen || canClose) {
      this.#runs.push({
        tokenIndex,
        config,
        start: offset,
        remaining: length,
        lengthMod3: length % 3,
        canOpen,
        canClose,
      });
    }
  }

  close(tokens: number[], afterToken = -1): void {
    const runs = this.#runs;
    const end = runs.length;
    let start = 0;
    // Runs from a closed label form a suffix. Each run is removed when its scope closes.
    if (afterToken >= 0) {
      start = end;
      while (start && runs[start - 1].tokenIndex > afterToken) {
        start--;
      }
    }
    if (end - start < 2) {
      runs.length = start;
      return;
    }
    let openersBottom: number[] | undefined;
    // Consumed slots in this scope hold unmatched openers in source order.
    let top = start;
    for (let index = start; index < end; index++) {
      const closer = runs[index];
      if (!closer.canClose) {
        runs[top++] = closer;
        continue;
      }
      // Each config owns two groups of three remainder classes; canOpen selects the second group.
      const bottomSlot = closer.config.bottomSlotBase + (closer.canOpen ? 3 : 0) + closer.lengthMod3;
      // Keep failure bounds in token order because stack slots can be reused.
      const bottom = openersBottom?.[bottomSlot] ?? 0;
      while (closer.remaining) {
        let candidate = top - 1;
        while (candidate >= start && runs[candidate].tokenIndex >= bottom) {
          const opener = runs[candidate];
          if (opener.config === closer.config && canPair(opener, closer)) {
            break;
          }
          candidate--;
        }
        if (candidate < start || runs[candidate].tokenIndex < bottom) {
          openersBottom ??= [];
          openersBottom[bottomSlot] = closer.tokenIndex;
          if (closer.canOpen) {
            runs[top++] = closer;
          }
          break;
        }
        const opener = runs[candidate];
        const use = opener.remaining >= 2 && closer.remaining >= 2 && closer.config.double ? 2 : 1;
        const openEnd = opener.start + opener.remaining;
        // Partial delimiters always define a single replacement; unsupported whole runs were filtered before matching.
        const openKind = use === 2 ? closer.config.double! : closer.config.single!;
        this.#record(tokens, opener.tokenIndex, openEnd - use, openEnd, openKind);
        this.#record(tokens, closer.tokenIndex, closer.start, closer.start + use, openKind + 1);
        opener.remaining -= use;
        closer.start += use;
        closer.remaining -= use;
        top = candidate + (opener.remaining ? 1 : 0);
      }
    }
    runs.length = start;
  }

  #record(tokens: number[], index: number, start: number, end: number, kind: InlineKind): void {
    // A boundary covering the whole run fits in the original token record.
    if (start === inlineTokenStart(tokens, index) && end === inlineTokenEnd(tokens, index)) {
      tokens[index * InlineTokenField.Stride | InlineTokenField.Kind] = kind;
      return;
    }
    const replacements = this.#replacements ??= [];
    replacements[index] ??= [];
    replacements[index].push({ start, end, kind });
  }

  finish(tokens: number[]): InlineTokenStream {
    this.close(tokens);
    return emitResolvedTokens(tokens, this.#replacements);
  }
}

export function emitResolvedTokens(
  tokens: number[],
  replacements?: readonly DelimiterReplacement[][],
): InlineTokenStream {
  let end = inlineTokenCount(tokens);
  let index = 0;
  while (index < end && inlineTokenKind(tokens, index) >= InlineRole.Text) {
    index++;
  }
  if (index === end) {
    return tokens;
  }
  // Past the last partial match, trailing raw markers remain implicit source text.
  const limit = replacements ? Math.max(index, replacements.length) : index;
  while (end > limit && inlineTokenKind(tokens, end - 1) < InlineRole.Text) {
    end--;
  }
  let write = index * InlineTokenField.Stride;
  // Without partial splits each input token emits at most one record, so compact in place.
  const result = replacements ? tokens.slice(0, write) : tokens;
  for (; index < end; index++) {
    const field = index * InlineTokenField.Stride;
    const kind = tokens[field];
    if (kind >= InlineRole.Text) {
      writeInlineToken(
        result,
        write,
        kind,
        tokens[field + InlineTokenField.Start],
        tokens[field + InlineTokenField.End],
        tokens[field + InlineTokenField.Data],
      );
      write += InlineTokenField.Stride;
    }
    else if (kind !== InlineKind.None) {
      const matched = replacements?.[index];
      let last: DelimiterReplacement | undefined;
      if (matched) {
        // Closing matches arrive in source order, followed by opening matches in reverse.
        let left = 0;
        let right = matched.length;
        while (left < right) {
          last = matched[left].kind & 1 ? matched[left++] : matched[--right];
          writeInlineToken(result, write, last.kind, last.start, last.end);
          write += InlineTokenField.Stride;
        }
      }
      // A decorator may attach to the literal portion left after a marker run.
      if (inlineTokenKind(tokens, index + 1) >= InlineRole.Decorate) {
        const start = last?.end ?? tokens[field + InlineTokenField.Start];
        const tokenEnd = tokens[field + InlineTokenField.End];
        if (start < tokenEnd) {
          writeInlineToken(result, write, InlineKind.LiteralText, start, tokenEnd);
          write += InlineTokenField.Stride;
        }
      }
    }
  }
  if (write === 0) {
    return emptyArray;
  }
  result.length = write;
  return result;
}

export function resolveDelimiterConfigs(configs: DelimiterConfig[], cjk: boolean): readonly ResolvedDelimiterConfig[] {
  const delimiters: ResolvedDelimiterConfig[] = [];
  for (let i = 0; i < configs.length; i++) {
    const config = configs[i];
    delimiters[config.token] = {
      single: config.single,
      double: config.double,
      allowIntraword: config.allowIntraword !== false,
      matchWholeRun: config.pairing.kind === "whole",
      ruleOfThree: config.pairing.kind === "partial" && Boolean(config.pairing.ruleOfThree),
      cjk,
      bottomSlotBase: i * 6,
    };
  }
  return delimiters;
}
