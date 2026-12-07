import { type BlockLines, isBlankLine, trimLineWhitespaceEnd } from "../../block/lines.ts";
import { Character } from "../../constants/character.ts";
import { InlineKind } from "../../constants/inline.ts";
import { findPatternEnd } from "../../inline/tokenizer.ts";
import { appendInlineToken, inlineTokenText } from "../../inline/tokens.ts";
import { isAsciiDigit, isAsciiLetter } from "../utils.ts";
import type { SyntaxFeature } from "../types.ts";

const htmlBlockTags = new Set((
  `address,article,aside,base,basefont,blockquote,body,caption,center,col,colgroup,` +
  `dd,details,dialog,dir,div,dl,dt,fieldset,figcaption,figure,footer,form,frame,frameset,` +
  `h1,h2,h3,h4,h5,h6,head,header,hr,html,iframe,legend,li,link,main,menu,menuitem,nav,noframes,` +
  `ol,optgroup,option,p,param,search,section,summary,table,tbody,td,tfoot,th,thead,title,tr,track,ul`
).split(","));
const htmlRawTerminators = new Map(
  ["pre", "script", "style", "textarea"].map((tag) => [tag, new RegExp(`</${tag}>`, "gi")]),
);
const htmlComment = /<!--(?:-?>|.*?-->)/sy;
// eslint-disable-next-line no-control-regex -- URI autolinks exclude ASCII controls.
const uriAutolink = /[A-Z][A-Z0-9+.\-]{1,31}:[^\x00-\x20\x7f<>]*/;
const emailLocal = /[\w!#$%&'*+\-/=?^`{|}~.]+/;
// At a dot or the closing angle, the boundary requires a final alphanumeric.
const domainLabel = /[A-Z0-9][A-Z0-9-]{0,62}\b/;
const autolink = new RegExp(`<(?:${uriAutolink.source}|${emailLocal.source}@${domainLabel.source}(?:\\.${domainLabel.source})*)>`, "iy");
const inlineHtml = /<[A-Za-z][A-Za-z0-9-]*(?:[ \t\n\r]+[A-Za-z_:][\w.:-]*(?:[ \t\n\r]*=[ \t\n\r]*(?:[^ \t\n\r"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t\n\r]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t\n\r]*>|<\?[\s\S]*?\?>|<![A-Za-z][\s\S]*?>|<!\[CDATA\[[\s\S]*?\]\]>/y;

function findHtmlBlockEnd(
  source: string,
  lines: BlockLines,
  start: number,
  contentOffset: number,
  terminator: string | RegExp,
): number {
  const lastEnd = lines.end(lines.length - 1);
  for (let line = start, searchFrom = contentOffset; searchFrom < lastEnd; searchFrom = lines.start(line)) {
    let hit: number;
    let hitEnd: number;
    if (typeof terminator === "string") {
      hit = source.indexOf(terminator, searchFrom);
      hitEnd = hit + terminator.length;
    }
    else {
      terminator.lastIndex = searchFrom;
      hit = terminator.exec(source)?.index ?? -1;
      hitEnd = terminator.lastIndex;
    }
    if (hit < 0 || hitEnd > lastEnd) {
      return -1;
    }
    while (lines.end(line) < hitEnd) {
      line++;
    }
    if (hit >= lines.start(line)) {
      return line + 1;
    }
  }
  return -1;
}

// Returns `""` for blank-line termination, a literal/raw-tag terminator, or `undefined` if not HTML.
function htmlTerminator(
  source: string,
  offset: number,
  lineEnd: number,
  allowCompleteTag: boolean,
): string | RegExp | undefined {
  const next = offset + 1;
  if (next >= lineEnd) {
    return;
  }
  const code = source.charCodeAt(next);
  if (code === Character.QuestionMark) {
    return "?>";
  }
  if (code === Character.ExclamationMark) {
    if (source.startsWith("!--", next)) {
      return "-->";
    }
    if (source.startsWith("![CDATA[", next)) {
      return "]]>";
    }
    if (next + 1 < lineEnd && isAsciiLetter(source.charCodeAt(next + 1))) {
      return ">";
    }
    return;
  }
  const closing = code === Character.Solidus;
  const tagStart = closing ? next + 1 : next;
  if (tagStart >= lineEnd || !isAsciiLetter(source.charCodeAt(tagStart))) {
    return;
  }
  let tagEnd = tagStart + 1;
  while (tagEnd < lineEnd) {
    const charCode = source.charCodeAt(tagEnd);
    if (!isAsciiLetter(charCode) && !isAsciiDigit(charCode) && charCode !== Character.HyphenMinus) {
      break;
    }
    tagEnd++;
  }
  const delimiter = tagEnd < lineEnd ? source.charCodeAt(tagEnd) : 0;
  if (
    delimiter !== 0 &&
    delimiter !== Character.Space &&
    delimiter !== Character.CharacterTabulation &&
    delimiter !== Character.GreaterThanSign &&
    delimiter !== Character.Solidus
  ) {
    return;
  }
  const tag = source.slice(tagStart, tagEnd).toLowerCase();
  if (!closing && delimiter !== Character.Solidus) {
    const rawEnd = htmlRawTerminators.get(tag);
    if (rawEnd) {
      return rawEnd;
    }
  }
  if (htmlBlockTags.has(tag)) {
    return "";
  }
  if (allowCompleteTag && delimiter !== 0) {
    const trimmedEnd = trimLineWhitespaceEnd(source, tagEnd, lineEnd);
    if (
      source.charCodeAt(trimmedEnd - 1) === Character.GreaterThanSign &&
      findPatternEnd(source.slice(offset, trimmedEnd), 0, inlineHtml) === trimmedEnd - offset
    ) {
      return "";
    }
  }
}

export const feature: SyntaxFeature = {
  block: {
    starts: [
      {
        codes: [
          Character.LessThanSign,
        ],
        interrupt(source, lines, index, contentOffset) {
          return htmlTerminator(source, contentOffset, lines.end(index), false) !== void 0;
        },
        start(source, lines, tokens, start, contentOffset) {
          const terminator = htmlTerminator(source, contentOffset, lines.end(start), true);
          if (terminator === void 0) {
            return;
          }
          let end = start + 1;
          let unterminated = false;
          if (terminator) {
            end = findHtmlBlockEnd(source, lines, start, contentOffset, terminator);
            if (end < 0) {
              end = lines.length;
              unterminated = true;
            }
          }
          else {
            while (end < lines.length && !isBlankLine(source, lines, end)) {
              end++;
            }
          }
          const value = lines.text(source, start, end, unterminated);
          const last = end - 1;
          return {
            node: {
              type: "html",
              value,
              position: void 0,
            },
            nextLine: end,
            start: lines.start(start),
            end: value.endsWith("\n") ? lines.next(last) : lines.end(last),
          };
        },
      },
    ],
  },
  inline: {
    scans: [
      {
        marker: Character.LessThanSign,
        scan(source, start, tokens) {
          const next = source.charCodeAt(start + 1);
          if (next <= Character.Space || next === Character.LessThanSign || next === Character.GreaterThanSign) {
            return start + 1;
          }
          if (next === Character.ExclamationMark && source.startsWith("--", start + 2)) {
            const end = findPatternEnd(source, start, htmlComment);
            if (end >= 0) {
              appendInlineToken(tokens, InlineKind.InlineHtml, start, end);
              return end;
            }
            return start + 1;
          }
          if (next !== Character.Solidus) {
            const autolinkEnd = findPatternEnd(source, start, autolink);
            if (autolinkEnd >= 0) {
              appendInlineToken(tokens, InlineKind.Autolink, start, autolinkEnd);
              return autolinkEnd;
            }
          }
          const htmlEnd = findPatternEnd(source, start, inlineHtml);
          if (htmlEnd >= 0) {
            appendInlineToken(tokens, InlineKind.InlineHtml, start, htmlEnd);
            return htmlEnd;
          }
          return start + 1;
        },
      },
    ],
    builds: [
      {
        kind: "leaf",
        token: InlineKind.InlineHtml,
        build(tokenIndex, position, context) {
          const text = inlineTokenText(context.view.text, context.tokens, tokenIndex);
          return {
            type: "html",
            value: text,
            position,
          };
        },
      },
    ],
  },
};
