import MarkdownIt, { type Token } from 'markdown-it';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  ExternalHyperlink,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  LevelFormat,
  AlignmentType,
  ImageRun,
  ShadingType,
  PageOrientation,
  type IParagraphOptions,
  type IRunStylePropertiesOptions,
  type NumberingDefinition,
} from 'docx';
import type {
  DocumentLanguage,
  PageOrientation as Orientation,
} from '../shared/types';
import { readImage, LocalImage } from './images';
import { safeExternalUrl } from './links';

const parser = new MarkdownIt({ html: false, breaks: false, linkify: true });
const border = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
type Item = { reference: string; level: number; used: boolean };
type Context = { quote?: number; listDepth?: number; item?: Item };
type Run = TextRun | ImageRun | ExternalHyperlink;
// The docx options are readonly; the inline walker needs a mutable copy.
type RunStyle = {
  -readonly [
    Key in keyof IRunStylePropertiesOptions
  ]?: IRunStylePropertiesOptions[Key];
};
export interface ConversionOptions {
  basePath?: string;
  title?: string;
  orientation?: Orientation;
  language?: DocumentLanguage;
}

export async function markdownToDocx(
  markdownText: string,
  options: ConversionOptions = {},
): Promise<Buffer> {
  if (typeof markdownText !== 'string')
    throw new TypeError('Ожидался текст Markdown.');
  const tokens = parser.parse(markdownText, {});
  const numbering: NumberingDefinition[] = [];
  let listId = 0;
  let cursor = 0;
  let imageBudget = 40 * 1024 * 1024;
  const imageCache = new Map<string, LocalImage | null>();

  async function imageRun(token: Token): Promise<TextRun | ImageRun> {
    // markdown-it normalizes destinations as URLs, so `%` becomes `%25`.
    // Decoding once restores the literal file name; malformed escapes fall
    // back to the raw value instead of failing the whole conversion.
    const raw = String(token.attrGet('src') || '');
    let source = raw;
    try {
      source = decodeURIComponent(raw);
    } catch {
      // Keep the unmodified value.
    }
    if (!imageCache.has(source)) {
      const image = await readImage(source, options.basePath);
      if (image && image.data.length <= imageBudget) {
        imageBudget -= image.data.length;
        imageCache.set(source, image);
      } else imageCache.set(source, null);
    }
    const image = imageCache.get(source);
    if (!image)
      return new TextRun(`[Изображение: ${token.content || 'без описания'}]`);
    const scale = Math.min(1, 580 / image.width, 720 / image.height);
    return new ImageRun({
      data: image.data,
      type: image.type,
      transformation: {
        width: Math.max(1, Math.round(image.width * scale)),
        height: Math.max(1, Math.round(image.height * scale)),
      },
      altText: {
        title: token.content || 'Изображение',
        description: token.content || 'Изображение',
        name: 'Markdown image',
      },
    });
  }

  async function inlineRuns(
    children: Token[] = [],
    initialStyle: RunStyle = {},
    linkDepth = 0,
  ): Promise<Run[]> {
    let index = 0;
    async function walk(
      stop: string | null,
      inherited: RunStyle,
      currentLinkDepth: number,
    ): Promise<Run[]> {
      const runs: Run[] = [];
      const style: RunStyle = { ...inherited };
      while (index < children.length) {
        const token = children[index];
        if (!token) break;
        index++;
        if (token.type === stop) break;
        switch (token.type) {
          case 'strong_open':
            style.bold = true;
            break;
          case 'strong_close':
            style.bold = inherited.bold || false;
            break;
          case 'em_open':
            style.italics = true;
            break;
          case 'em_close':
            style.italics = inherited.italics || false;
            break;
          case 's_open':
            style.strike = true;
            break;
          case 's_close':
            style.strike = inherited.strike || false;
            break;
          case 'text':
            runs.push(new TextRun({ text: token.content, ...style }));
            break;
          case 'code_inline':
            runs.push(
              new TextRun({
                text: token.content,
                ...style,
                font: 'Courier New',
                shading: { type: ShadingType.CLEAR, fill: 'EEF2F6' },
              }),
            );
            break;
          case 'softbreak':
          case 'hardbreak':
            runs.push(new TextRun({ text: '', break: 1, ...style }));
            break;
          case 'image':
            runs.push(await imageRun(token));
            break;
          case 'link_open': {
            const url = safeExternalUrl(token.attrGet('href'));
            const nested = await walk(
              'link_close',
              url ? { ...style, color: '2563EB', underline: {} } : style,
              url ? currentLinkDepth + 1 : currentLinkDepth,
            );
            // Word cannot nest hyperlinks; an inner link degrades to styled text.
            if (url && currentLinkDepth === 0)
              runs.push(new ExternalHyperlink({ link: url, children: nested }));
            else runs.push(...nested);
            break;
          }
          default:
            if (token.children)
              runs.push(
                ...(await inlineRuns(token.children, style, currentLinkDepth)),
              );
            else if (token.content)
              runs.push(new TextRun({ text: token.content, ...style }));
        }
      }
      return runs;
    }
    return walk(null, initialStyle, linkDepth);
  }

  function paragraph(
    children: Run[],
    context: Context = {},
    extra: Partial<IParagraphOptions> = {},
  ): Paragraph {
    let config: IParagraphOptions = {
      children: children.length ? children : [new TextRun('')],
      spacing: { after: 160, line: 276 },
      ...extra,
    };
    if (context.quote) {
      config = {
        ...config,
        indent: { left: 480 * context.quote + 720 * (context.listDepth || 0) },
        border: {
          left: {
            style: BorderStyle.SINGLE,
            size: 14,
            color: '94A3B8',
            space: 10,
          },
        },
      };
    }
    if (context.item && !context.item.used) {
      context.item.used = true;
      config = {
        ...config,
        numbering: {
          reference: context.item.reference,
          level: context.item.level,
        },
      };
    } else if (context.item) {
      config = {
        ...config,
        indent: {
          left: 720 * (context.item.level + 1) + 480 * (context.quote || 0),
        },
      };
    } else if (context.listDepth) {
      // Code blocks and other non-list blocks inside an item keep the list
      // indentation without consuming the item's bullet/number.
      config = {
        ...config,
        indent: {
          left: 720 * context.listDepth + 480 * (context.quote || 0),
        },
      };
    }
    return new Paragraph(config);
  }

  async function readTable(context: Context): Promise<Table | Paragraph> {
    const rows: TableRow[] = [];
    let cells: TableCell[] = [];
    let header = false;
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (!token) break;
      cursor++;
      if (token.type === 'table_close') break;
      if (token.type === 'thead_open') header = true;
      else if (token.type === 'thead_close') header = false;
      else if (token.type === 'tr_open') cells = [];
      else if (token.type === 'th_open' || token.type === 'td_open') {
        const contents: Run[] = [];
        const cellHeader = token.type === 'th_open';
        const alignStyle = String(token.attrGet('style') || '');
        const alignment = alignStyle.includes('center')
          ? AlignmentType.CENTER
          : alignStyle.includes('right')
            ? AlignmentType.RIGHT
            : AlignmentType.LEFT;
        while (cursor < tokens.length) {
          const next = tokens[cursor];
          if (!next || ['th_close', 'td_close'].includes(next.type)) break;
          cursor++;
          if (next.type === 'inline')
            contents.push(
              ...(await inlineRuns(next.children || [], {
                bold: cellHeader,
              })),
            );
          else if (next.content) contents.push(new TextRun(next.content));
        }
        cursor++;
        cells.push(
          new TableCell({
            children: [
              new Paragraph({
                children: contents.length ? contents : [new TextRun('')],
                alignment,
                spacing: { after: 80 },
              }),
            ],
            shading: cellHeader ? { fill: 'EEF2F6' } : undefined,
            margins: { top: 90, bottom: 90, left: 120, right: 120 },
            borders: {
              top: border,
              bottom: border,
              left: border,
              right: border,
            },
          }),
        );
      } else if (token.type === 'tr_close' && cells.length)
        rows.push(new TableRow({ children: cells, tableHeader: header }));
    }
    if (!rows.length) return paragraph([], context);
    return new Table({
      rows,
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: border,
        bottom: border,
        left: border,
        right: border,
        insideHorizontal: border,
        insideVertical: border,
      },
    });
  }

  async function readList(
    openToken: Token,
    context: Context,
  ): Promise<(Paragraph | Table)[]> {
    const ordered = openToken.type === 'ordered_list_open';
    const end = ordered ? 'ordered_list_close' : 'bullet_list_close';
    const level = Math.min(context.listDepth || 0, 8);
    const reference = `list-${++listId}`;
    const start = Math.max(1, Number(openToken.attrGet('start')) || 1);
    numbering.push({
      reference,
      levels: Array.from({ length: 9 }, (_, depth) => ({
        level: depth,
        format: ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
        text: ordered ? `%${depth + 1}.` : ['•', '◦', '▪'][depth % 3],
        alignment: AlignmentType.LEFT,
        start: depth === level ? start : 1,
        style: {
          paragraph: { indent: { left: 720 * (depth + 1), hanging: 300 } },
        },
      })),
    });
    const result: (Paragraph | Table)[] = [];
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (!token) break;
      cursor++;
      if (token.type === end) break;
      if (token.type === 'list_item_open') {
        const item: Item = { reference, level, used: false };
        const itemContext = {
          ...context,
          listDepth: (context.listDepth || 0) + 1,
          item,
        };
        const blocks = await readBlocks('list_item_close', itemContext);
        if (!item.used) blocks.unshift(paragraph([], itemContext));
        result.push(...blocks);
      }
    }
    return result;
  }

  async function readBlocks(
    stop: string | null,
    context: Context = {},
  ): Promise<(Paragraph | Table)[]> {
    const blocks: (Paragraph | Table)[] = [];
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (!token) break;
      cursor++;
      if (token.type === stop) break;
      switch (token.type) {
        case 'paragraph_open':
        case 'heading_open': {
          const contents: Run[] = [];
          const close =
            token.type === 'heading_open' ? 'heading_close' : 'paragraph_close';
          while (cursor < tokens.length) {
            const child = tokens[cursor];
            if (!child || child.type === close) break;
            cursor++;
            if (child.type === 'inline')
              contents.push(
                ...(await inlineRuns(
                  child.children || [],
                  context.quote ? { italics: true } : {},
                )),
              );
            else if (child.content) contents.push(new TextRun(child.content));
          }
          if (cursor < tokens.length) cursor++;
          const headings = [
            HeadingLevel.HEADING_1,
            HeadingLevel.HEADING_2,
            HeadingLevel.HEADING_3,
            HeadingLevel.HEADING_4,
            HeadingLevel.HEADING_5,
            HeadingLevel.HEADING_6,
          ];
          const headingIndex = Number(token.tag.slice(1)) - 1;
          const heading =
            token.type === 'heading_open' ? headings[headingIndex] : undefined;
          blocks.push(
            paragraph(
              contents,
              context,
              heading
                ? {
                    heading,
                    keepNext: true,
                    spacing: { before: 240, after: 160 },
                  }
                : {},
            ),
          );
          break;
        }
        case 'bullet_list_open':
        case 'ordered_list_open':
          blocks.push(...(await readList(token, context)));
          break;
        case 'blockquote_open':
          blocks.push(
            ...(await readBlocks('blockquote_close', {
              ...context,
              quote: (context.quote || 0) + 1,
            })),
          );
          break;
        case 'fence':
        case 'code_block': {
          const lines = token.content.replace(/\n$/, '').split('\n');
          blocks.push(
            paragraph(
              lines.map(
                (text, index) =>
                  new TextRun({
                    text,
                    break: index ? 1 : 0,
                    font: 'Courier New',
                    size: 20,
                  }),
              ),
              // A code block is not a list item paragraph, so it must not
              // consume the bullet/number of the surrounding item.
              { ...context, item: undefined },
              {
                shading: { type: ShadingType.CLEAR, fill: 'F1F5F9' },
                spacing: { before: 120, after: 180, line: 260 },
              },
            ),
          );
          break;
        }
        case 'hr':
          blocks.push(paragraph([], context, { border: { bottom: border } }));
          break;
        case 'table_open':
          blocks.push(await readTable(context));
          blocks.push(new Paragraph(''));
          break;
        case 'inline':
          blocks.push(
            paragraph(await inlineRuns(token.children || []), context),
          );
          break;
        default:
          if (token.content)
            blocks.push(paragraph([new TextRun(token.content)], context));
      }
    }
    return blocks;
  }

  const children = await readBlocks(null);
  const orientation =
    options.orientation === 'landscape'
      ? PageOrientation.LANDSCAPE
      : PageOrientation.PORTRAIT;
  const language = options.language === 'en-US' ? 'en-US' : 'ru-RU';
  const document = new Document({
    title: options.title || 'Документ Markdown',
    creator: 'Редактор Markdown',
    description: 'Создано из Markdown локально средствами JavaScript',
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 22, language: { value: language } },
          paragraph: { spacing: { after: 160 } },
        },
      },
    },
    numbering: { config: numbering },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838, orientation },
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        children: children.length ? children : [new Paragraph('')],
      },
    ],
  });
  return Packer.toBuffer(document);
}
