import { escapeHtml } from './html.util.js';

/**
 * The HTML 4 Latin-1 entities, U+00A0 to U+00FF in order: the accented letters of most
 * European languages (`&eacute;`, `&Uuml;`, `&ntilde;`), as editors and templates write them.
 */
const LATIN_1_NAMES = [
  'nbsp', 'iexcl', 'cent', 'pound', 'curren', 'yen', 'brvbar', 'sect', 'uml', 'copy', 'ordf', 'laquo',
  'not', 'shy', 'reg', 'macr', 'deg', 'plusmn', 'sup2', 'sup3', 'acute', 'micro', 'para', 'middot',
  'cedil', 'sup1', 'ordm', 'raquo', 'frac14', 'frac12', 'frac34', 'iquest', 'Agrave', 'Aacute', 'Acirc', 'Atilde',
  'Auml', 'Aring', 'AElig', 'Ccedil', 'Egrave', 'Eacute', 'Ecirc', 'Euml', 'Igrave', 'Iacute', 'Icirc', 'Iuml',
  'ETH', 'Ntilde', 'Ograve', 'Oacute', 'Ocirc', 'Otilde', 'Ouml', 'times', 'Oslash', 'Ugrave', 'Uacute', 'Ucirc',
  'Uuml', 'Yacute', 'THORN', 'szlig', 'agrave', 'aacute', 'acirc', 'atilde', 'auml', 'aring', 'aelig', 'ccedil',
  'egrave', 'eacute', 'ecirc', 'euml', 'igrave', 'iacute', 'icirc', 'iuml', 'eth', 'ntilde', 'ograve', 'oacute',
  'ocirc', 'otilde', 'ouml', 'divide', 'oslash', 'ugrave', 'uacute', 'ucirc', 'uuml', 'yacute', 'thorn', 'yuml',
];

const NAMED_ENTITIES: Record<string, string> = {
  ...latin1Entities(),
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  euro: '€',
  pound: '£',
  times: '×',
  zwnj: '',
  zwj: '',
  // Invisible in a browser, so nothing in the text
  shy: '',
  lrm: '',
  rlm: '',
  // Spaces, as nbsp
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  // Letters and quotes beyond Latin-1
  OElig: 'Œ',
  oelig: 'œ',
  Scaron: 'Š',
  scaron: 'š',
  Yuml: 'Ÿ',
  sbquo: '‚',
  bdquo: '„',
  lsaquo: '‹',
  rsaquo: '›',
  // Symbols of buttons and prices, as in `View order &rarr;`
  larr: '←',
  uarr: '↑',
  rarr: '→',
  darr: '↓',
  harr: '↔',
  lArr: '⇐',
  rArr: '⇒',
  check: '✓',
  hearts: '♥',
  star: '☆',
  starf: '★',
  minus: '−',
  asymp: '≈',
  ne: '≠',
  le: '≤',
  ge: '≥',
  infin: '∞',
  permil: '‰',
  prime: '′',
  Prime: '″',
  dagger: '†',
  Dagger: '‡',
};

function latin1Entities(): Record<string, string> {
  return Object.fromEntries(LATIN_1_NAMES.map((name, index) => [name, String.fromCodePoint(0xa0 + index)]));
}

/**
 * Decodes numeric character references and the common named entities: the Latin-1 set and
 * the usual typographic ones and symbols, as `&rarr;`. `&Eacute;` is É and `&eacute;` é; a name not found as written
 * is looked up in lower case, as `&AMP;` or `&MDASH;`.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, entity: string) =>
    entity[0] === '#' ? (numericEntity(entity) ?? match) : (namedEntity(entity) ?? match),
  );
}

/** `#233` or `#xE9`, or undefined for a code point that isn't a character. */
function numericEntity(entity: string): string | undefined {
  const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : undefined;
}

function namedEntity(name: string): string | undefined {
  if (Object.hasOwn(NAMED_ENTITIES, name)) {
    return NAMED_ENTITIES[name];
  }
  const lower = name.toLowerCase();
  return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : undefined;
}

const BLOCK_END = /<\/(p|div|h[1-6]|table|ul|ol|blockquote|section|article|header|footer)\s*>/gi;
/** Tags that start a new line or cell in the text: in a link's label, they become a space. */
const LABEL_BREAK = /<\/?(br|hr|li|tr|t[dh]|p|div|h[1-6]|table|ul|ol|blockquote|section|article|header|footer)\b[^>]*>/gi;
const ATTRIBUTE = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');

/**
 * A plain-text version of an HTML body, for the `text/plain` alternative when a mail
 * has none: paragraphs and headings become blank-line separated blocks, list items get a
 * `- ` bullet, table cells are separated by spaces, and links keep their target:
 * `Track your order (https://shop.example.com/orders/42)`. A `<` that doesn't start a tag,
 * as in `Orders < $50`, stays in the text, and a `<pre>` block keeps its lines.
 * A link that is only an image is labelled with its `alt`.
 */
export function htmlToText(source: string): string {
  const preformatted: string[] = [];
  let text = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(PRE, (_match, inner: string) => setAside(preformattedText(inner), preformatted))
    .replace(/\s+/g, ' ');

  text = text.replace(LINK, linkText);

  text = text
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n\n----\n\n')
    // A paragraph or div that opens the item stays on the bullet's line
    .replace(/<li\b[^>]*>(?:\s*<(?:p|div)\b[^>]*>)*/gi, '\n- ')
    .replace(/<\/tr\s*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(BLOCK_END, '\n\n')
    .replace(/<(p|div|h[1-6]|table|ul|ol|blockquote)\b[^>]*>/gi, (tag) => (/^<div/i.test(tag) ? '\n' : '\n\n'));

  text = decodeEntities(stripTags(text)).replace(PREVIEW_PADDING, ' ');
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(SET_ASIDE, (match, index: string) => preformatted[Number(index)] ?? match);
}

/**
 * Ten or more characters with no width, and the spaces between them: the padding templates put after
 * the preview text. One or two may join an emoji or set the direction of a word, so they stay.
 */
const PREVIEW_PADDING = /(?:(?:\u034f|[\u00ad\u200b-\u200f\u2060\ufeff])[ \t\u00a0\u2007]*){10,}/g;

const LINK = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;

/** A link's label followed by its target: `Track your order (https://shop.example.com/orders/42)`. */
function linkText(_match: string, attributes: string, label: string): string {
  const href = attributeValue(attributes, 'href');
  const inner = stripTags(label.replace(LABEL_BREAK, ' ')).trim() || imageLabel(label);
  if (!href || href.startsWith('#') || /^javascript:/i.test(href)) {
    return inner;
  }
  const target = href.replace(/^mailto:/i, '');
  // `href` has its entities decoded, so compare it with the label decoded too, and
  // without the spaces a break added (a long URL wrapped with a `<br>`)
  const shown = decodeEntities(stripTags(label).trim() || inner);
  return !inner || shown === target || shown === href ? target : `${inner} (${target})`;
}

/** The `alt` of the first image that has one: the label of a button or logo that is only an image. */
function imageLabel(label: string): string {
  for (const [, attributes] of label.matchAll(/<img\b([^>]*)>/gi)) {
    const alt = attributeValue(attributes, 'alt')?.replace(/\s+/g, ' ');
    if (alt) {
      return escapeHtml(alt);
    }
  }
  return '';
}

const PRE = /<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi;
const SET_ASIDE = /\ue000(\d+)\ue000/g;

/** A placeholder, on its own paragraph, that whitespace collapsing leaves alone. */
function setAside(text: string, store: string[]): string {
  if (!text) {
    return '<p></p>';
  }
  store.push(text);
  return `<p>\ue000${store.length - 1}\ue000</p>`;
}

/** A `<pre>` block's text with its lines and indentation, as a browser shows it. */
function preformattedText(inner: string): string {
  const text = decodeEntities(stripTags(inner.replace(LINK, linkText).replace(/<br\b[^>]*>/gi, '\n')));
  return text.replace(/\r\n?/g, '\n').replace(/^\n/, '').trimEnd();
}

/**
 * Only a `<` followed by a letter, `/`, `!` or `?` starts a tag, a comment or a
 * declaration: a bare one, as in `a < b` or `<3`, is text, so it stays.
 */
function stripTags(html: string): string {
  return html.replace(/<[a-z/!?][^>]*>/gi, '');
}

function attributeValue(attributes: string, name: string): string | undefined {
  const match = ATTRIBUTE(name).exec(` ${attributes}`);
  if (!match) {
    return undefined;
  }
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

/**
 * The links in a mail, in order and without duplicates: every `href` in the HTML
 * (entities decoded, so `&amp;` in a query string is `&` again), then URLs in the text
 * part that the HTML didn't have. `#fragment`, `cid:` and `mailto:` targets are skipped.
 */
export function extractLinks(htmlBody: string | undefined, textBody: string | undefined): string[] {
  const links: string[] = [];
  const add = (link: string) => {
    if (link && !links.includes(link)) {
      links.push(link);
    }
  };

  if (htmlBody) {
    const body = htmlBody.replace(/<!--[\s\S]*?-->/g, '');
    for (const tag of body.matchAll(/<(?:a|area)\b([^>]*)>/gi)) {
      const href = attributeValue(tag[1], 'href');
      if (href && !/^(#|cid:|mailto:|javascript:)/i.test(href)) {
        add(href);
      }
    }
  }

  if (textBody) {
    for (const match of textBody.matchAll(/\bhttps?:\/\/[^\s<>"'()[\]]+/gi)) {
      add(match[0].replace(/[.,;:!?]+$/, ''));
    }
  }

  return links;
}
