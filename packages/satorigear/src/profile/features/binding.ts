import { Character } from "../../constants/character.ts";
import { InlineKind } from "../../constants/inline.ts";
import { findPatternEnd } from "../../inline/tokenizer.ts";
import {
  appendInlineToken,
  inlineTokenData,
  inlineTokenEnd,
  inlineTokenStart,
} from "../../inline/tokens.ts";
import type { SyntaxFeature } from "../types.ts";
import type { Attributes } from "./attributes/types.ts";

const leadingWhitespace = /\s*/y;

export const feature: SyntaxFeature = {
  inline: {
    scans: [
      {
        marker: Character.LeftCurlyBracket,
        scan(source, start, tokens) {
          if (source.charCodeAt(start + 1) !== Character.LeftCurlyBracket) {
            return -1;
          }
          let separator = -1;
          for (let offset = start + 2; offset + 1 < source.length; offset++) {
            const code = source.charCodeAt(offset);
            if (source.charCodeAt(offset + 1) !== code) {
              continue;
            }
            if (code === Character.RightCurlyBracket) {
              const valueEnd = separator < 0 ? offset : separator;
              return findPatternEnd(source, start + 2, leadingWhitespace) < valueEnd
                ? appendInlineToken(tokens, InlineKind.Binding, start, offset + 2, valueEnd)
                : -1;
            }
            if (code === Character.LeftCurlyBracket) {
              return -1;
            }
            if (code === Character.VerticalLine && separator < 0) {
              separator = offset;
            }
          }
          return -1;
        },
      },
    ],
    builds: [
      {
        kind: "leaf",
        token: InlineKind.Binding,
        build(tokenIndex, position, context) {
          const source = context.view.text;
          const start = inlineTokenStart(context.tokens, tokenIndex) + 2;
          const end = inlineTokenEnd(context.tokens, tokenIndex) - 2;
          const separator = inlineTokenData(context.tokens, tokenIndex);
          const value = source.slice(start, separator).trim();
          const defaultValue = separator === end ? "" : source.slice(separator + 2, end).trim();
          const attributes: Attributes = { ":value": value };
          if (defaultValue) {
            attributes.defaultValue = defaultValue;
          }
          return {
            type: "inlineComponent",
            name: "binding",
            attributes,
            children: [],
            position,
          };
        },
      },
    ],
  },
};
