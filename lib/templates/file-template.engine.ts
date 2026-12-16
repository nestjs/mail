import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { MailTemplateError } from '../errors/mail-template.error.js';
import type { FileTemplateEngineOptions, MailTemplateRenderOptions } from '../interfaces/mail-template.interface.js';
import { HtmlScanner, unsafeHtml } from '../message/html.util.js';
import { MailTemplateEngine } from './mail-template.engine.js';
import {
  compileTemplate,
  type CompiledTemplate,
  type PartialInclude,
  renderTemplate,
  TEMPLATE_NAME,
  type TemplateKind,
} from './template-compiler.util.js';

/** A language tag such as `pl`, `pt-BR` or `zh-Hant-TW`: it becomes part of a file name. */
const LOCALE = /^[A-Za-z0-9]{1,8}(?:[-_][A-Za-z0-9]{1,8})*$/;
/** RFC 5646 asks a length limit to allow 35 characters; a longer locale would make long file names and many lookups. */
const MAX_LOCALE_LENGTH = 35;

const EXTENSIONS: Record<TemplateKind, string> = { html: '.html', text: '.txt' };

/**
 * Renders mail from a directory of template files, with no dependencies:
 *
 * ```ts
 * MailModule.forRoot({
 *   transport,
 *   templates: new FileTemplateEngine({ dir: join(import.meta.dirname, 'mail/templates'), layout: 'layout' }),
 * });
 * ```
 *
 * `template: 'order-confirmation'` with the locale `pl` renders `order-confirmation.pl.html`,
 * else `order-confirmation.html`, and `order-confirmation.pl.txt` or
 * `order-confirmation.txt` as the text part when one exists. `{{> footer}}` includes
 * `partials/footer.html` (or `.txt`), looked up the same way.
 *
 * The syntax is a subset of Handlebars, so the templates move to Handlebars unchanged:
 * `{{ path.to.value }}` (HTML-escaped), `{{{ raw }}}`, `{{#if}}`, `{{#unless}}` and
 * `{{#each}}` with `{{else}}`, `this`, `@index`, `@first`, `@last`, `@key`, `@root`,
 * `../`, `{{> partial}}` and `{{! comments }}`. No helpers: the mail class prepares the
 * values. Escaping protects element content and quoted attribute values, so a `{{ }}`
 * anywhere else in a tag, or right after a `<`, is a compile error, as with the `html` tag.
 * For the same reason, an HTML partial goes in element content, a comment, a raw text element
 * or a quoted attribute value, ends with its tags and comments closed, and doesn't end the
 * comment, element or value it is included in; between attributes, only a partial of plain
 * attributes can go.
 */
export class FileTemplateEngine extends MailTemplateEngine {
  private readonly dir: string;
  private readonly layout: string | undefined;
  private readonly cache: boolean;
  /** By path relative to `dir`: the compiled file, or `undefined` when there is no such file. */
  private readonly files = new Map<string, Promise<CompiledTemplate | undefined>>();

  constructor(options: FileTemplateEngineOptions) {
    super();

    if (!options || typeof options.dir !== 'string' || !options.dir) {
      throw new TypeError('FileTemplateEngine needs `dir`, the directory of the templates');
    }
    if (options.layout !== undefined && (typeof options.layout !== 'string' || !TEMPLATE_NAME.test(options.layout))) {
      throw new TypeError(`FileTemplateEngine: \`layout\` must be a template name, such as "layout" (got ${String(options.layout)})`);
    }
    if (options.cache !== undefined && typeof options.cache !== 'boolean') {
      throw new TypeError('FileTemplateEngine: `cache` must be a boolean');
    }

    this.dir = resolve(options.dir);
    this.layout = options.layout;
    this.cache = options.cache ?? true;
  }

  async render(name: string, context: object, { locale }: MailTemplateRenderOptions): Promise<{ html: string; text?: string }> {
    if (typeof name !== 'string' || !TEMPLATE_NAME.test(name)) {
      throw new MailTemplateError(
        `Invalid template name "${String(name)}": use letters, digits, "-" and "_", with "/" between folders, ` +
          'and no extension',
        { template: String(name) },
      );
    }
    if (locale !== undefined && (typeof locale !== 'string' || locale.length > MAX_LOCALE_LENGTH || !LOCALE.test(locale))) {
      throw new MailTemplateError(`Invalid locale "${String(locale)}" for the template "${name}"`, { template: name });
    }

    const html = await this.find(name, 'html', locale);
    if (!html) {
      throw new MailTemplateError(
        `No template "${name}" in ${this.dir} (looked for ${this.candidates(name, 'html', locale).join(', ')})`,
        { template: name },
      );
    }
    const text = await this.find(name, 'text', locale);

    return {
      html: await this.renderFile(html, context, locale),
      ...(text && { text: await this.renderFile(text, context, locale) }),
    };
  }

  /** The template with its partials, wrapped in the layout (the text layout only if there is one). */
  private async renderFile(template: CompiledTemplate, context: object, locale: string | undefined): Promise<string> {
    const body = renderTemplate(template, context, await this.partials(template, locale));
    if (this.layout === undefined) {
      return body;
    }

    if (template.endsOutsideContent) {
      // The layout reads on after `{{{ body }}}` as if the body ended in element content
      throw new MailTemplateError(
        `it ends inside a tag, a comment or a raw text element such as <style>, where the layout around it can't be checked`,
        { file: template.file, shownAs: template.shownAs },
      );
    }

    const layout = await this.find(this.layout, template.kind, locale);
    if (!layout) {
      if (template.kind === 'text') {
        return body;
      }
      throw new MailTemplateError(
        `No layout "${this.layout}" in ${this.dir} (looked for ${this.candidates(this.layout, 'html', locale).join(', ')})`,
        { template: this.layout },
      );
    }

    // SafeHtml, so the layout inserts it as it is with either {{{ body }}} or {{ body }}
    const wrapped = { ...context, body: template.kind === 'html' ? unsafeHtml(body) : body };
    return renderTemplate(layout, wrapped, await this.partials(layout, locale));
  }

  /**
   * Every partial `template` includes, directly or through other partials, by name. Once all
   * are loaded, checks that each HTML partial fits where it is included.
   */
  private async partials(template: CompiledTemplate, locale: string | undefined): Promise<Map<string, CompiledTemplate>> {
    const found = new Map<string, CompiledTemplate>();
    await this.loadPartials(template, locale, found);

    for (const includer of [template, ...found.values()]) {
      for (const { name, at, region } of includer.kind === 'html' ? includer.partials : []) {
        const problem = misplacedPartial(found.get(name)!, region, found);
        if (problem) {
          throw new MailTemplateError(`{{> ${name}}}: ${problem}`, { file: includer.file, shownAs: includer.shownAs, ...at });
        }
      }
    }
    return found;
  }

  private async loadPartials(
    template: CompiledTemplate,
    locale: string | undefined,
    found: Map<string, CompiledTemplate>,
  ): Promise<void> {
    for (const { name, at } of template.partials) {
      if (found.has(name)) {
        continue;
      }

      const partial = await this.find(`partials/${name}`, template.kind, locale);
      if (!partial) {
        throw new MailTemplateError(
          `no partial "${name}" (looked for ${this.candidates(`partials/${name}`, template.kind, locale).join(', ')})`,
          { file: template.file, shownAs: template.shownAs, ...at },
        );
      }
      found.set(name, partial);
      await this.loadPartials(partial, locale, found);
    }
  }

  private async find(name: string, kind: TemplateKind, locale: string | undefined): Promise<CompiledTemplate | undefined> {
    for (const candidate of this.candidates(name, kind, locale)) {
      const template = await this.load(candidate, kind);
      if (template) {
        return template;
      }
    }
    return undefined;
  }

  /** `name.pt-BR.html`, `name.pt.html`, `name.html`: the most specific locale first. */
  private candidates(name: string, kind: TemplateKind, locale: string | undefined): string[] {
    const tags: string[] = [];
    for (let tag = locale ?? ''; tag; tag = tag.slice(0, Math.max(tag.lastIndexOf('-'), tag.lastIndexOf('_'), 0))) {
      tags.push(tag);
    }
    return [...tags.map((tag) => `${name}.${tag}${EXTENSIONS[kind]}`), `${name}${EXTENSIONS[kind]}`];
  }

  private load(file: string, kind: TemplateKind): Promise<CompiledTemplate | undefined> {
    if (!this.cache) {
      return this.read(file, kind);
    }

    let template = this.files.get(file);
    if (!template) {
      template = this.read(file, kind);
      this.files.set(file, template);
      // A file that failed to compile is read again next time
      template.catch(() => this.files.delete(file));
    }
    return template;
  }

  private async read(file: string, kind: TemplateKind): Promise<CompiledTemplate | undefined> {
    const path = join(this.dir, file);
    // Names are checked before they get here; this holds even if that check ever changes
    if (!path.startsWith(this.dir + sep)) {
      throw new MailTemplateError(`The template file ${file} is outside ${this.dir}`);
    }

    let source: string;
    try {
      source = await readFile(path, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
        return undefined;
      }
      throw error;
    }

    return compileTemplate(source, { path, shownAs: file, kind });
  }
}

/**
 * Why an HTML partial can't go where it is included, if it can't. The template that includes it
 * reads on as if the partial left it where it was, so the partial must end in element content
 * (it is read from there on its own), and neither it nor the partials it includes may end the
 * comment, raw text element or quoted attribute value it is in: a value after it could then land
 * in an unquoted attribute, unchecked.
 */
function misplacedPartial(
  partial: CompiledTemplate,
  region: PartialInclude['region'],
  found: ReadonlyMap<string, CompiledTemplate>,
): string | undefined {
  if (region === 'attributes') {
    // Values there can't be checked, and the template reads on as if it were still between attributes
    if (!partial.static) {
      return `${partial.shownAs} is between attributes, where only plain attributes can go: no values, blocks or partials`;
    }
    // Read from inside a tag, it must stay in that tag and end where it began: before an attribute
    const scanner = new HtmlScanner().write('<a ');
    let left = false;
    for (const c of partial.literal) {
      left ||= scanner.write(c).region === 'content';
    }
    return !left && scanner.region === 'attributes'
      ? undefined
      : `${partial.shownAs} doesn't stay between attributes: keep it in the tag, ` +
          'and end it with a quoted value or a space after the last attribute';
  }
  if (partial.endsOutsideContent) {
    return `${partial.shownAs} ends inside a tag, a comment or a raw text element such as <style>, where what follows it can't be checked`;
  }

  const rules: Record<Exclude<PartialInclude['region'], 'content' | 'attributes'>, [(file: CompiledTemplate) => boolean, string]> = {
    comment: [(file) => !file.commentSafe, 'can end the comment'],
    raw: [(file) => file.literal.includes('</'), 'holds a "</", which can end the raw text element (such as <style>)'],
    double: [(file) => file.literal.includes('"'), 'holds a ", which ends the attribute value'],
    single: [(file) => file.literal.includes("'"), "holds a ', which ends the attribute value"],
  };
  if (region === 'content') {
    return undefined;
  }
  const [ends, what] = rules[region];

  // It and the partials it includes all land where it is included
  const seen = new Set<CompiledTemplate>();
  const culprit = (file: CompiledTemplate): CompiledTemplate | undefined => {
    if (seen.has(file)) {
      return undefined;
    }
    seen.add(file);
    if (ends(file)) {
      return file;
    }
    for (const { name } of file.partials) {
      const nested = culprit(found.get(name)!);
      if (nested) {
        return nested;
      }
    }
    return undefined;
  };
  const file = culprit(partial);
  return file && `${file.shownAs} ${what} it is included in`;
}
