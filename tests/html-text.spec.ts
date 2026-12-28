import { html, unsafeHtml } from '../lib/index.js';
import { escapeHtml, isSafeHtml } from '../lib/message/html.util.js';
import { decodeEntities, extractLinks, htmlToText } from '../lib/message/text.util.js';

describe('html template values', () => {
  it('renders true and bigint as text, and escapes objects through String()', () => {
    const value = { toString: () => '<i>obj</i>' };
    expect(html`<p>${true} ${10n} ${value as never}</p>`.value).toBe('<p>true 10 &lt;i&gt;obj&lt;/i&gt;</p>');
  });

  it('renders nested arrays, skipping null and false items', () => {
    expect(html`<p>${['a', null, ['<b>', false, html`<i>c</i>`]]}</p>`.value).toBe('<p>a&lt;b&gt;<i>c</i></p>');
  });

  it('gives the same string from value, String() and a template literal', () => {
    const safe = html`<b>${'x'}</b>`;
    expect(String(safe)).toBe('<b>x</b>');
    expect(`${safe}`).toBe('<b>x</b>');
    expect(Object.isFrozen(safe)).toBe(true);
  });

  it('recognizes SafeHtml by its global brand, so a copy of the package agrees', () => {
    expect(isSafeHtml(html`x`)).toBe(true);
    expect(isSafeHtml({ value: 'x', [Symbol.for('@nestjs/mail:safe-html')]: true })).toBe(true);
    expect(isSafeHtml({ value: 'x', [Symbol('@nestjs/mail:safe-html')]: true })).toBe(false);
    expect(isSafeHtml('x')).toBe(false);
    expect(isSafeHtml(null)).toBe(false);
  });

  it('unsafeHtml() takes strings only', () => {
    expect(() => unsafeHtml(42 as never)).toThrow('unsafeHtml() takes a string');
  });

  it('allows a value right after a tag closed, in a single-quoted attribute, and after an end tag', () => {
    expect(html`<b>${'a'}</b>${'<'}<a title='${"it's"}'>x</a>`.value).toBe('<b>a</b>&lt;<a title=\'it&#39;s\'>x</a>');
  });

  it('names the interpolation that is in the wrong place', () => {
    expect(() => html`<p>${'ok'}</p><a href=${'x'}>`).toThrow(/interpolation #2/);
  });

  it('escapeHtml() escapes the five characters that matter, nothing else', () => {
    expect(escapeHtml(`&<>"' zażółć /=\``)).toBe('&amp;&lt;&gt;&quot;&#39; zażółć /=`');
  });
});

describe('entities', () => {
  it('decodes numeric references, decimal and hex, and the common named ones', () => {
    expect(decodeEntities('&#65;&#x42;&#X43; &euro;&hellip;&MDASH; &copy;')).toBe('ABC €…— ©');
  });

  it('leaves unknown names and invalid code points as they are', () => {
    expect(decodeEntities('&bogus; &#0; &#xD800; &#x110000; & amp;')).toBe('&bogus; &#0; &#xD800; &#x110000; & amp;');
  });

  it('decodes the accented letters of the Latin-1 set, upper and lower case apart', () => {
    expect(decodeEntities('&Eacute;t&eacute; &agrave; S&atilde;o Paulo, &Uuml;ber, se&ntilde;or')).toBe(
      'Été à São Paulo, Über, señor',
    );
    expect(decodeEntities('&AElig;&aelig; &ETH;&eth; &THORN;&thorn; &szlig;')).toBe('Ææ Ðð Þþ ß');
  });

  it('decodes the names with digits and the letters and quotes beyond Latin-1', () => {
    expect(decodeEntities('m&sup2; &frac12; &deg;C &laquo;&nbsp;c&oelig;ur&nbsp;&raquo; &bdquo;ja&ldquo;')).toBe(
      'm² ½ °C « cœur » „ja“',
    );
  });

  it('leaves out the invisible soft hyphen and direction marks', () => {
    expect(decodeEntities('Donau&shy;dampf&shy;schiff &lrm;abc&rlm;')).toBe('Donaudampfschiff abc');
  });

  it('leaves a name that only Object.prototype knows as it is', () => {
    expect(decodeEntities('&constructor; &Constructor;')).toBe('&constructor; &Constructor;');
  });
});

describe('htmlToText()', () => {
  it('decodes the arrows, stars and check marks of buttons and lists', () => {
    expect(htmlToText('<a href="https://a.example/o/42">View order &rarr;</a>')).toBe('View order → (https://a.example/o/42)');
    expect(htmlToText('<p>&larr; Back</p><p>&check; Paid</p><p>&starf;&starf;&star;</p><p>&minus;5&nbsp;&deg;C &le; 0</p>')).toBe(
      '← Back\n\n✓ Paid\n\n★★☆\n\n−5 °C ≤ 0',
    );
    expect(htmlToText('<p>3&Prime; &rArr; 6&prime;</p>')).toBe('3″ ⇒ 6′');
  });

  it('keeps the lines and indentation of a pre block', () => {
    const html =
      '<p>Your receipt:</p><pre>\nItem      Qty  Price\nT-shirt     2  &euro;30\n  <b>Total</b>      &euro;30\n</pre><p>Thanks!</p>';
    expect(htmlToText(html)).toBe('Your receipt:\n\nItem      Qty  Price\nT-shirt     2  €30\n  Total      €30\n\nThanks!');
  });

  it('leaves no blank lines for an empty pre block', () => {
    expect(htmlToText('<p>a</p><pre>\n\n</pre><p>b</p>')).toBe('a\n\nb');
  });

  it('keeps the breaks of a pre block written on one line with br tags', () => {
    expect(htmlToText('<pre>ERROR db timeout<br>  at query (db.js:12)</pre>')).toBe('ERROR db timeout\n  at query (db.js:12)');
  });

  it('keeps the target of a link inside a pre block', () => {
    expect(htmlToText('<pre>see <a href="https://dash.example.com/i/42">incident</a>\n  next</pre>')).toBe(
      'see incident (https://dash.example.com/i/42)\n  next',
    );
  });

  it('turns a French html body with entities into readable text', () => {
    expect(htmlToText('<p>Votre commande a &eacute;t&eacute; exp&eacute;di&eacute;e.</p><p>&Agrave; bient&ocirc;t&nbsp;!</p>')).toBe(
      'Votre commande a été expédiée.\n\nÀ bientôt !',
    );
  });

  it('keeps the label only for fragment and javascript: links', () => {
    expect(htmlToText('<a href="#top">Top</a> <a href="javascript:alert(1)">Click</a>')).toBe('Top Click');
  });

  it('shows a link once when its label is its target', () => {
    expect(htmlToText('<a href="https://a.example/x">https://a.example/x</a>')).toBe('https://a.example/x');
    expect(htmlToText('<a href="mailto:help@example.com">help@example.com</a>')).toBe('help@example.com');
    expect(htmlToText('<a href="https://a.example/x"><img src="cid:logo"></a>')).toBe('https://a.example/x');
  });

  it('shows a link once when its label is its target with escaped characters', () => {
    const url = 'https://a.example/verify?user=42&token=abc';
    expect(htmlToText(html`<a href="${url}">${url}</a>`.value)).toBe(url);
    expect(htmlToText('<a href="mailto:o&#39;neil@example.com">o&#39;neil@example.com</a>')).toBe("o'neil@example.com");
  });

  it('labels a link that is only an image with its alt text', () => {
    expect(htmlToText('<a href="https://a.example"><img src="cid:shop" alt="Shop the sale"></a>')).toBe('Shop the sale (https://a.example)');
    expect(htmlToText("<a href='https://a.example'><img alt='Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;' src=x></a>")).toBe(
      'Tom & <b>Jerry</b> (https://a.example)',
    );
    // A logo with a dark-mode twin, and a tracking image before it
    expect(htmlToText('<a href="https://a.example"><img alt=""><img alt="Acme"><img alt="Acme"></a>')).toBe('Acme (https://a.example)');
  });

  it('shows an image link once when its alt text is its target', () => {
    expect(htmlToText('<a href="https://a.example"><img alt="https://a.example"></a>')).toBe('https://a.example');
    expect(htmlToText('<a href="mailto:help@a.example"><img alt="help@a.example"></a>')).toBe('help@a.example');
    expect(htmlToText('<a href="https://a.example/?a=1&amp;b=2"><img alt="https://a.example/?a=1&amp;b=2"></a>')).toBe(
      'https://a.example/?a=1&b=2',
    );
  });

  it('leaves out the alt text of an image next to the text it illustrates', () => {
    expect(htmlToText('<a href="https://a.example/mug"><img alt="Blue mug"> Blue mug</a>')).toBe('Blue mug (https://a.example/mug)');
    expect(htmlToText('<p><img alt="Blue mug"></p><p>Blue mug</p>')).toBe('Blue mug');
  });

  it('keeps the words of a label apart where a br or a block splits them', () => {
    expect(htmlToText('<a href="https://a.example/confirm">Confirm<br>your email</a>')).toBe(
      'Confirm your email (https://a.example/confirm)',
    );
    expect(htmlToText('<a href="https://a.example/o/42"><div>Order #42</div><div><b>Ship</b>ped</div></a>')).toBe(
      'Order #42 Shipped (https://a.example/o/42)',
    );
    expect(htmlToText('<a href="https://a.example/o/42"><header>Order #42</header><footer>Shipped</footer></a>')).toBe(
      'Order #42 Shipped (https://a.example/o/42)',
    );
  });

  it('shows a URL label wrapped with a br as the URL alone', () => {
    expect(htmlToText('<a href="https://a.example/a/b">https://a.example/a/<br>b</a>')).toBe('https://a.example/a/b');
  });

  it('reads single-quoted and unquoted href attributes, entities decoded', () => {
    expect(htmlToText("<a href='https://a.example/?a=1&amp;b=2'>A</a> <a href=https://b.example>B</a>")).toBe(
      'A (https://a.example/?a=1&b=2) B (https://b.example)',
    );
  });

  it('turns hr into a rule and a br into a line break, and never leaves more than one blank line', () => {
    expect(htmlToText('<div>one<br>two</div><hr><p>three</p><p></p><p></p><p>four</p>')).toBe('one\ntwo\n\n----\n\nthree\n\nfour');
  });

  it('keeps a list item on its bullet line when it starts with a paragraph or div', () => {
    expect(htmlToText('<ul>\n<li><p>One</p>\n</li>\n<li><p>Two</p>\n</li>\n</ul>')).toBe('- One\n\n- Two');
    expect(htmlToText('<ol><li><div class="x"><p>Nested</p></div></li></ol>')).toBe('- Nested');
  });

  it('turns a br with attributes into a line break too', () => {
    expect(htmlToText('<p>Hi Ada,<br class="x">your order<br style="line-height:0" />shipped</p>')).toBe(
      'Hi Ada,\nyour order\nshipped',
    );
  });

  it('drops head, style, script and title whatever their case', () => {
    expect(htmlToText('<HEAD><TITLE>t</TITLE></HEAD><SCRIPT>x()</SCRIPT><Style>p{}</Style><P>Body</P>')).toBe('Body');
  });

  it('leaves out the invisible padding after a preview text', () => {
    // As react-email's `<Preview>` writes it, then as a hand-written template does
    const reactEmail = '\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff'.repeat(150);
    expect(htmlToText(`<div style="display:none">Shipped<div>${reactEmail}</div></div><p>Hi Ada</p>`)).toBe('Shipped\n\nHi Ada');
    expect(htmlToText(`<div>Shipped${'&#847;&zwnj;&nbsp;&#8199;&shy;'.repeat(80)}</div><p>Hi Ada</p>`)).toBe('Shipped\n\nHi Ada');
  });

  it('keeps the joiners inside emoji and words, and direction marks', () => {
    for (const text of ['\u{1f469}\u200d\u{1f4bb} می\u200cخواهم', 'שלום\u200f \u200eAcme']) {
      expect(htmlToText(`<p>${text}</p>`)).toBe(text);
    }
  });

  it('keeps a bare < as text, as a browser does, instead of dropping the words up to the next tag', () => {
    expect(htmlToText('<p>Orders < $50 ship in <b>3 days</b></p>')).toBe('Orders < $50 ship in 3 days');
    expect(htmlToText('<table><tr><td>We <3 you</td><td>Ada</td></tr></table>')).toBe('We <3 you Ada');
    expect(htmlToText(html`<p>a < ${'b'} and <i>c</i></p>`.value)).toBe('a < b and c');
    expect(htmlToText('<p>a <!x> b <?y> c </ z> d</p>')).toBe('a b c d');
  });

  it('turns table rows into lines', () => {
    expect(htmlToText('<table><tr><th>Item</th><th>Qty</th></tr><tr><td>Dune</td><td>2</td></tr></table>')).toBe('Item Qty\nDune 2');
  });
});

describe('extractLinks()', () => {
  it('ignores links inside HTML comments', () => {
    expect(extractLinks('<!-- <a href="https://hidden.example">x</a> --><a href="https://shown.example">y</a>', undefined)).toEqual([
      'https://shown.example',
    ]);
  });

  it('skips javascript: and empty hrefs, and keeps a link once', () => {
    expect(
      extractLinks('<a href="javascript:void(0)">x</a><a href="">e</a><a href="https://a.example">a</a><a href="https://a.example">again</a>', undefined),
    ).toEqual(['https://a.example']);
  });

  it('strips trailing punctuation from text links, but keeps it inside the URL', () => {
    expect(extractLinks(undefined, 'Go to https://a.example/x?y=1!, or http://b.example/a.b; (https://c.example/p).')).toEqual([
      'https://a.example/x?y=1',
      'http://b.example/a.b',
      'https://c.example/p',
    ]);
  });

  it('finds nothing in empty bodies', () => {
    expect(extractLinks(undefined, undefined)).toEqual([]);
    expect(extractLinks('', '')).toEqual([]);
  });
});
