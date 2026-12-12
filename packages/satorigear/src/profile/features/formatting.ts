import { Character } from "../../constants/character.ts";
import { InlineKind } from "../../constants/inline.ts";
import { type DelimiterConfig, DelimiterPairing } from "../../inline/delimiter.ts";
import { findMarkerRunEnd, type InlineScanRule } from "../../inline/tokenizer.ts";
import { appendInlineToken } from "../../inline/tokens.ts";
import type { InlineBuildRule } from "../../inline/profile.ts";
import type { SyntaxFeature } from "../types.ts";

function createEmphasisDelimiter(token: InlineKind, allowIntraword: boolean): DelimiterConfig {
  return {
    token,
    single: InlineKind.EmphasisOpen,
    double: InlineKind.StrongOpen,
    allowIntraword,
    pairing: DelimiterPairing.RuleOfThree,
  };
}

function createScan(marker: Character, kind: InlineKind): InlineScanRule {
  return {
    marker,
    scan(source, start, tokens) {
      return appendInlineToken(tokens, kind, start, findMarkerRunEnd(source, start, marker));
    },
  };
}

function createBuild(token: InlineKind, type: "emphasis" | "strong" | "delete"): InlineBuildRule {
  return {
    kind: "pair",
    token,
    build: (open, close, position, children) => ({ type, children, position }),
  };
}

const emphasis = {
  inline: {
    delimiters: [
      createEmphasisDelimiter(InlineKind.AsteriskRun, true),
      createEmphasisDelimiter(InlineKind.UnderscoreRun, false),
    ],
    scans: [
      createScan(Character.Asterisk, InlineKind.AsteriskRun),
      createScan(Character.LowLine, InlineKind.UnderscoreRun),
    ],
    builds: [
      createBuild(InlineKind.EmphasisOpen, "emphasis"),
      createBuild(InlineKind.StrongOpen, "strong"),
    ],
  },
} satisfies SyntaxFeature;

const strikethrough = {
  scan: createScan(Character.Tilde, InlineKind.TildeRun),
  build: createBuild(InlineKind.DeleteOpen, "delete"),
};

export interface StrikethroughOptions {
  singleTilde?: boolean;
}

export function feature(options?: boolean | StrikethroughOptions): SyntaxFeature {
  if (!options) {
    return emphasis;
  }
  return {
    inline: {
      delimiters: [...emphasis.inline.delimiters, {
        token: InlineKind.TildeRun,
        single: options === true || options.singleTilde !== false ? InlineKind.DeleteOpen : void 0,
        double: InlineKind.DeleteOpen,
        allowIntraword: true,
        pairing: DelimiterPairing.Whole,
      }],
      scans: [...emphasis.inline.scans, strikethrough.scan],
      builds: [...emphasis.inline.builds, strikethrough.build],
    },
  };
}
