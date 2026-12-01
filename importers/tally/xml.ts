export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

// Tally can export control characters both literally and as numeric references.
function stripControls(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

export function decodeTallyBuffer(buf: Uint8Array): string {
  let encoding = 'utf-8';
  if (buf[0] === 0xff && buf[1] === 0xfe) {
    encoding = 'utf-16le';
  } else if (buf[0] === 0xfe && buf[1] === 0xff) {
    encoding = 'utf-16be';
  }

  // TextDecoder consumes the BOM for all three encodings.
  return stripControls(new TextDecoder(encoding, { fatal: true }).decode(buf));
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  return stripControls(
    text.replace(
      /&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g,
      (_match, entity: string) => {
        if (!entity.startsWith('#')) {
          return entities[entity];
        }

        const codePoint = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
        return String.fromCodePoint(codePoint);
      }
    )
  );
}

export function parseXml(text: string): XmlNode {
  const tag = /<(\/?)([\w:.\-]+)\s*/y;
  const attribute = /([\w:.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*/y;
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  let position = 0;

  function appendText(value: string) {
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.text += value;
    } else if (value.trim()) {
      throw new Error(`Unexpected XML text outside the root at ${position}`);
    }
  }

  while (position < text.length) {
    if (text[position] !== '<') {
      const nextTag = text.indexOf('<', position);
      const end = nextTag === -1 ? text.length : nextTag;
      appendText(decodeEntities(text.slice(position, end)));
      position = end;
      continue;
    }

    const comment = text.startsWith('<!--', position);
    const cdata = text.startsWith('<![CDATA[', position);
    if (comment || cdata || text.startsWith('<?', position)) {
      const delimiter = comment ? '-->' : cdata ? ']]>' : '?>';
      const start = position + (comment ? 4 : cdata ? 9 : 2);
      const end = text.indexOf(delimiter, start);
      if (end === -1) {
        throw new Error(`Unterminated XML section at ${position}`);
      }
      if (cdata) {
        appendText(stripControls(text.slice(start, end)));
      }
      position = end + delimiter.length;
      continue;
    }

    tag.lastIndex = position;
    const match = tag.exec(text);
    if (!match) {
      throw new Error(`Invalid or unsupported XML tag at ${position}`);
    }

    const [, closing, name] = match;
    position = tag.lastIndex;
    if (closing) {
      if (text[position] !== '>' || stack.pop()?.name !== name) {
        throw new Error(`Unexpected XML closing tag </${name}>`);
      }
      position++;
      continue;
    }

    const attributes: [string, string][] = [];
    while (text[position] !== '>' && !text.startsWith('/>', position)) {
      attribute.lastIndex = position;
      const match = attribute.exec(text);
      if (!match) {
        throw new Error(`Invalid XML attribute in <${name}> at ${position}`);
      }
      attributes.push([match[1], decodeEntities(match[2] ?? match[3])]);
      position = attribute.lastIndex;
    }

    const node: XmlNode = {
      name,
      attrs: Object.fromEntries(attributes),
      children: [],
      text: '',
    };
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else if (root) {
      throw new Error('XML has multiple root elements');
    } else {
      root = node;
    }

    if (text[position] === '>') {
      stack.push(node);
      position++;
    } else {
      position += 2;
    }
  }

  if (!root || stack.length) {
    throw new Error('Incomplete XML document');
  }
  return root;
}
