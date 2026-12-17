const SAFE_HTML = Symbol.for('@nestjs/mail:safe-html');

/**
 * HTML that is safe to embed as is: built by the `html` template (which escaped every
 * interpolated value) or explicitly marked with `unsafeHtml()`. Its string value is in
 * `value`; `String(safeHtml)` gives the same.
 */
export interface SafeHtml {
  readonly value: string;
  readonly [SAFE_HTML]: true;
  toString(): string;
}

function safe(value: string): SafeHtml {
  return Object.freeze({ value, [SAFE_HTML]: true as const, toString: () => value });
}

export function isSafeHtml(value: unknown): value is SafeHtml {
  return typeof value === 'object' && value !== null && (value as SafeHtml)[SAFE_HTML] === true;
}

/** Values the `html` template accepts. Anything else is converted with `String()` and escaped. */
export type HtmlValue = SafeHtml | string | number | bigint | boolean | null | undefined | readonly HtmlValue[];

/** Elements whose content is text up to their end tag: a `<` inside them starts nothing. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes `& < > " '`, which makes text safe in element content and in quoted attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/**
 * An auto-escaping template tag. Every interpolated value is escaped unless it is
 * `SafeHtml` itself (a nested `html` template, or `unsafeHtml()`); arrays are
 * rendered item by item; `null`, `undefined`, `false` and `''` render nothing, so
 * `${order.gift && html`...`}` works.
 *
 * ```ts
 * html`<p>Hello ${user.name}</p><ul>${items.map((item) => html`<li>${item.title}</li>`)}</ul>`
 * ```
 *
 * Escaping protects element content and *quoted* attribute values, so those are the
 * only places a value may go. An interpolation inside a tag but outside quotes throws:
 * right after `=` (`<a href=${url}>`, where a space in the value would start a new
 * attribute) or between attributes (`<a ${attrs}>`, where escaping doesn't stop
 * `onclick=x` from becoming an attribute). Attributes built at runtime go through a
 * nested `html` template or `unsafeHtml()`, and may be left out the same way:
 * `<a ${external && html`target="_blank"`}>`. A value right after a `<` throws too, since
 * it would start a tag: write `&lt;` for a less-than sign. Escaping can't make a URL safe:
 * check that links built from user input are `https:` URLs.
 */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0];
  const scanner = new HtmlScanner().write(out);
  for (let i = 0; i < values.length; i++) {
    const unquoted = /=\s*$/.test(strings[i]);
    // Between attributes, a value that renders nothing adds none: `<a ${external && html`target="_blank"`}>`
    if (scanner.context === 'tag' && !isSafeHtml(values[i]) && (unquoted || !isNothing(values[i]))) {
      throw new TypeError(
        unquoted
          ? `html: quote the attribute value that interpolation #${i + 1} goes into ` +
            `(write attr="\${value}", not attr=\${value})`
          : out.endsWith('<')
            ? `html: interpolation #${i + 1} follows a "<", where it would start a tag (write &lt; for a less-than sign)`
            : `html: interpolation #${i + 1} is inside a tag but not in a quoted attribute value, ` +
              'where escaping cannot protect it (build attributes with a nested html template or unsafeHtml())',
      );
    }

    const next = render(values[i]) + strings[i + 1];
    scanner.write(next);
    out += next;
  }

  return safe(out);
}

type ScannerState =
  | 'text'
  | 'lt' // after a `<` in text
  | 'end-open' // after `</`
  | 'decl' // after `<!`
  | 'decl-dash' // after `<!-`
  | 'bogus' // a declaration, processing instruction or bad end tag, up to its `>`
  | 'comment'
  | 'tag-name'
  | 'before-attr'
  | 'attr-name'
  | 'after-attr-name'
  | 'before-value' // after `=`
  | 'unquoted'
  | 'double'
  | 'single'
  | 'after-value' // right after a quoted value
  | 'self-closing' // after a `/` in a tag
  | 'raw' // the content of a raw text element, such as `<style>`
  | 'raw-lt' // after a `<` in it
  | 'raw-end'; // after `</` in it, reading a tag name

/**
 * Reads HTML from the start, as a browser's tokenizer does, to tell where a value written
 * next lands: element content (a comment counts), inside a tag, or in a quoted attribute
 * value. The `html` tag feeds it everything it renders, and template files their own text.
 */
export class HtmlScanner {
  private state: ScannerState = 'text';
  /** The tag being read: its lowercased name, and whether it is an end tag. */
  private tagName = '';
  private endTag = false;
  /** In a comment: its last three characters, and its length. */
  private commentTail = '';
  private commentLength = 0;
  /** In a raw text element: its name, and the name of the end tag being read. */
  private rawName = '';
  private rawEnd = '';

  write(chunk: string): this {
    for (const c of chunk) {
      this.step(c);
    }
    return this;
  }

  get context(): 'text' | 'tag' | 'quoted' {
    switch (this.state) {
      case 'text':
      case 'comment':
      case 'raw':
        return 'text';
      case 'double':
      case 'single':
        return 'quoted';
      default:
        // Inside a tag or a declaration, or right after a `<`, where the next value may open a tag
        return 'tag';
    }
  }

  /** A scanner at the same place, to read on from there on its own. */
  copy(): HtmlScanner {
    return Object.assign(new HtmlScanner(), this);
  }

  /** In element content: not in a tag, a comment or a raw text element such as `<style>`. */
  get inContent(): boolean {
    return this.state === 'text';
  }

  /** Where it is, as a string: two scanners with the same one read what follows the same way. */
  get position(): string {
    switch (this.state) {
      case 'text':
        return this.state;
      case 'comment':
        // Only its trailing dashes and "!" can end it
        return `${this.state} ${Math.min(this.commentLength, 2)} ${/[-!]*$/.exec(this.commentTail)![0]}`;
      case 'raw':
      case 'raw-lt':
        return `${this.state} ${this.rawName}`;
      case 'raw-end':
        return `${this.state} ${this.rawName} ${this.rawEnd}`;
      default:
        return `${this.state} ${this.endTag ? '/' : ''}${this.tagName}`;
    }
  }

  private step(c: string): void {
    switch (this.state) {
      case 'text':
        if (c === '<') {
          this.state = 'lt';
        }
        return;
      case 'lt':
        if (isLetter(c)) {
          this.openTag(c, false);
        } else if (c === '/') {
          this.state = 'end-open';
        } else if (c === '!') {
          this.state = 'decl';
        } else if (c === '?') {
          this.state = 'bogus';
        } else {
          // A bare `<`, as in `a < b`, is text
          this.state = 'text';
          this.step(c);
        }
        return;
      case 'end-open':
        if (isLetter(c)) {
          this.openTag(c, true);
        } else {
          this.state = c === '>' ? 'text' : 'bogus';
        }
        return;
      case 'decl':
      case 'decl-dash':
        if (c === '-' && this.state === 'decl') {
          this.state = 'decl-dash';
        } else if (c === '-') {
          this.state = 'comment';
          this.commentTail = '';
          this.commentLength = 0;
        } else {
          this.state = 'bogus';
          this.step(c);
        }
        return;
      case 'bogus':
        if (c === '>') {
          this.state = 'text';
        }
        return;
      case 'comment':
        // Ends at `-->` or `--!>`, or at once as `<!-->` or `<!--->`
        if (
          c === '>' &&
          (/--!?$/.test(this.commentTail) ||
            this.commentLength === 0 ||
            (this.commentLength === 1 && this.commentTail === '-'))
        ) {
          this.state = 'text';
        } else {
          this.commentTail = (this.commentTail + c).slice(-3);
          this.commentLength++;
        }
        return;
      case 'tag-name':
        if (isSpace(c)) {
          this.state = 'before-attr';
        } else if (c === '/') {
          this.state = 'self-closing';
        } else if (c === '>') {
          this.closeTag();
        } else {
          this.tagName += c.toLowerCase();
        }
        return;
      case 'before-attr':
      case 'after-attr-name':
        if (isSpace(c)) {
          return;
        }
        if (c === '/') {
          this.state = 'self-closing';
        } else if (c === '>') {
          this.closeTag();
        } else if (c === '=' && this.state === 'after-attr-name') {
          this.state = 'before-value';
        } else {
          // Quotes and a leading `=` are part of the name
          this.state = 'attr-name';
        }
        return;
      case 'attr-name':
        if (isSpace(c)) {
          this.state = 'after-attr-name';
        } else if (c === '/') {
          this.state = 'self-closing';
        } else if (c === '>') {
          this.closeTag();
        } else if (c === '=') {
          this.state = 'before-value';
        }
        return;
      case 'before-value':
        if (isSpace(c)) {
          return;
        }
        if (c === '"') {
          this.state = 'double';
        } else if (c === "'") {
          this.state = 'single';
        } else if (c === '>') {
          this.closeTag();
        } else {
          this.state = 'unquoted';
        }
        return;
      case 'unquoted':
        if (isSpace(c)) {
          this.state = 'before-attr';
        } else if (c === '>') {
          this.closeTag();
        }
        return;
      case 'double':
      case 'single':
        if (c === (this.state === 'double' ? '"' : "'")) {
          this.state = 'after-value';
        }
        return;
      case 'after-value':
      case 'self-closing':
        if (isSpace(c) && this.state === 'after-value') {
          this.state = 'before-attr';
        } else if (c === '/') {
          this.state = 'self-closing';
        } else if (c === '>') {
          this.closeTag();
        } else {
          this.state = 'before-attr';
          this.step(c);
        }
        return;
      case 'raw':
        if (c === '<') {
          this.state = 'raw-lt';
        }
        return;
      case 'raw-lt':
        if (c === '/') {
          this.state = 'raw-end';
          this.rawEnd = '';
        } else {
          this.state = 'raw';
          this.step(c);
        }
        return;
      case 'raw-end':
        if (isLetter(c)) {
          this.rawEnd += c.toLowerCase();
        } else if (this.rawEnd === this.rawName && (isSpace(c) || c === '/' || c === '>')) {
          // Its end tag
          this.tagName = this.rawName;
          this.endTag = true;
          this.state = 'tag-name';
          this.step(c);
        } else {
          this.state = 'raw';
          this.step(c);
        }
        return;
    }
  }

  private openTag(first: string, endTag: boolean): void {
    this.state = 'tag-name';
    this.tagName = first.toLowerCase();
    this.endTag = endTag;
  }

  private closeTag(): void {
    if (!this.endTag && RAW_TEXT.has(this.tagName)) {
      this.state = 'raw';
      this.rawName = this.tagName;
    } else {
      this.state = 'text';
    }
  }
}

function isLetter(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

function isSpace(c: string): boolean {
  return c === ' ' || c === '\n' || c === '\t' || c === '\f' || c === '\r';
}

/**
 * Marks a string as trusted HTML: it is embedded without escaping. For HTML you
 * produced yourself, such as a sanitized rich-text field or a rendered partial.
 * Never pass user input.
 */
export function unsafeHtml(value: string): SafeHtml {
  if (typeof value !== 'string') {
    throw new TypeError('unsafeHtml() takes a string');
  }
  return safe(value);
}

/** `null`, `undefined`, `false` and `''`: what renders as nothing. */
function isNothing(value: HtmlValue): value is null | undefined | false | '' {
  return value === null || value === undefined || value === false || value === '';
}

function render(value: HtmlValue): string {
  if (isNothing(value)) {
    return '';
  }
  if (isSafeHtml(value)) {
    return value.value;
  }
  if (Array.isArray(value)) {
    return value.map(render).join('');
  }
  return escapeHtml(String(value));
}
