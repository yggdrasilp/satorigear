奔走も虚しく、技術・流通を手に入れた地霊殿は、兵器の開発に乗り出した。

その兵器の名は——

<h1 align="center">サトリギア</h1>

<pre align="center">🧪 Working in Progress</pre>

<p align="center">
  <a href="https://npmx.dev/package/satorigear"><img
    src="https://img.shields.io/npm/v/satorigear?color=EA7FA0&labelColor=232122"
    alt="[version]"
  ></a>
  <a href="https://npmx.dev/package/satorigear"><img
    src="https://img.shields.io/npm/dm/satorigear?color=EA7FA0&labelColor=232122"
    alt="[downloads]"
  ></a>
  <a href="https://github.com/yggdrasilp/satorigear/blob/main/LICENSE"><img
    src="https://img.shields.io/github/license/yggdrasilp/satorigear?color=EA7FA0&labelColor=232122"
    alt="[license]"
  ></a>
</p>

SatoriGear is a blazing fast markdown parser with full incremental support that outputs MDAST.

It includes built-in support for GFM and MDC syntax and is fully compliant with the CommonMark specification. The plugin API is not yet public.

## Installation

```bash
pnpm i satorigear
```

## Usage

```ts
// Or `import { createParser }` if you don't need incremental documents.
import { createDocumentParser } from "satorigear";

const parser = createDocumentParser({
  features: {
    attributes: true,
    binding: true,
    breaks: true,
    cjk: true,
    component: true,
    emoji: true,
    footnote: true,
    frontmatter: true,
    math: true,
    strikethrough: true,
    table: true,
    taskList: true,
  },
});

// one-shot parse
const mdast = parser.parse("...");

// incremental edit
const document = parser.createDocument("...");
document.edit([
  { start: 66, end: 66, text: ":" },
  { start: 66, end: 66, text: "nuxt-img" },
]);
const mdast = document.tree;
```

## Performance

Benchmarked against Sätteri <sup>0.11.7</sup> and Remark (`mdast-util-from-markdown@2.0.3`), which also produce MDAST, with feature sets kept as equivalent as possible for each profile.

<!-- benchmark:start environment -->

> Median of 4 isolated mean-time runs at commit [`969e9a7`](https://github.com/yggdrasilp/satorigear/commit/969e9a74ae25d8f44a9aacfbf8a5228b881ec9ee) on Apple M3, node 26.13.1, arm64-darwin.
> SatoriGear and Sätteri run in paired AB/BA order; comparisons are normalized to SatoriGear (↑ faster, ↓ slower). Lower time and higher throughput are better.

<!-- benchmark:end -->

<!-- benchmark:start parse -->

### CommonMark

#### CommonMark 0.31.2 specification, 205025 bytes, 1 document

| Engine | Mean time | vs. SatoriGear | Throughput |
| --- | ---: | ---: | ---: |
| **SatoriGear** | 331 µs | baseline | 591 MiB/s |
| Sätteri | 952 µs | ↓ 2.88× | 205 MiB/s |
| Remark | 55.1 ms | ↓ 166.59× | 3.55 MiB/s |

#### CommonMark 0.31.2 examples, 14919 bytes, 652 documents

| Engine | Mean time | vs. SatoriGear | Throughput |
| --- | ---: | ---: | ---: |
| **SatoriGear** | 308 µs | baseline | 46.2 MiB/s |
| Sätteri | 1.45 ms | ↓ 4.72× | 9.80 MiB/s |
| Remark | 18.6 ms | ↓ 60.36× | 0.77 MiB/s |

### Built-in features

#### Rust release history, 910115 bytes, 1 document

| Engine | Mean time | vs. SatoriGear | Throughput |
| --- | ---: | ---: | ---: |
| **SatoriGear** | 7.06 ms | baseline | 123 MiB/s |
| Sätteri | 11.5 ms | ↓ 1.63× | 75.4 MiB/s |

#### Public APIs README, 232580 bytes, 1 document

| Engine | Mean time | vs. SatoriGear | Throughput |
| --- | ---: | ---: | ---: |
| **SatoriGear** | 1.14 ms | baseline | 195 MiB/s |
| Sätteri | 2.56 ms | ↓ 2.25× | 86.7 MiB/s |

<!-- benchmark:end -->
