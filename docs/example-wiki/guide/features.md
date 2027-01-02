# Features

## Code

```js
function hello(name) {
  return `Hello ${name}!`;
}
```

## Maths

Inline $e^{i\pi} + 1 = 0$, a price of $5 stays as text, and a block:

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

## Diagrams

```mermaid
graph LR
  A[README.md] -->|includes| B[getting-started.md]
  A -->|includes a section of| C[features.md]
```

### draw.io

A `.drawio` file (its first page):

![[../images/architecture.drawio]]

Only its second page, by name:

![[architecture.drawio#Rendering]]

## Tables and footnotes

| Syntax | Result |
| --- | --- |
| `[[Page]]` | Link |
| `![[Page]]` | Include |

| Left | Centre | Right |
| :--- | :---: | ---: |
| a | b | c |
| longer text | longer text | longer text |

<div align="center">

**Centred** Markdown, and a centred table:

| A | B |
| --- | --- |
| 1 | 2 |

</div>

<p align="right">Right-aligned paragraph.</p>

Includes are resolved like wiki links[^1].

[^1]: Relative to the page, then from the root, then by name.

## Coloured text

[Red]{red}, [orange]{orange}, [yellow]{yellow}, [green]{green}, [blue]{blue}, [purple]{purple}, [gray]{gray}, and [any **colour**]{#d4359b}.
[A coloured wiki link: [[getting-started]]]{green}, or [[includes]]{purple}. [Unknown]{colour} stays as typed.

## Extended syntax {#extended}

==Highlighted==, H~2~O, X^2^, ~~struck~~, emoji :tada: :+1:. This heading has the id `extended`: [[features#extended]].

Wiki
: A site of linked pages.

Include
: A page shown inside another one.
: Written `![[page.md]]` on its own line.

## Images

![Logo](../images/logo.svg)

![[logo.svg|64]]

## Files

A link to a file that is not a page opens it in the wiki, as text: [hello.py](../files/hello.py).
