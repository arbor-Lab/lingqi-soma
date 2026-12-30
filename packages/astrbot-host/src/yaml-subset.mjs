/**
 * Strict minimal YAML subset parser for AstrBot metadata.yaml.
 * Zero external dependencies.
 *
 * Supported subset:
 * - Blank lines and `#` full-line comments
 * - Top-level `key: value` scalars (plain, single-quoted, double-quoted, bool, number, null)
 * - Inline arrays of scalars: `tags: [a, "b", 'c']`
 * - Single-level block sequences:
 *     tags:
 *       - a
 *       - b
 *
 * Unsupported syntax throws YamlSubsetError explicitly (never silently swallowed):
 * - Document markers (`---`, `...`)
 * - Anchors/aliases (`&name`, `*name`)
 * - Tags (`!tag`, `!!str`)
 * - Block scalars (`|`, `>`, `|-`, `>-`)
 * - Nested maps / deep indentation
 * - Duplicate keys, missing colons, malformed quotes/brackets
 */

export class YamlSubsetError extends Error {
  /**
   * @param {string} message
   * @param {number} line
   */
  constructor(message, line) {
    super(`YAML subset error at line ${line}: ${message}`);
    this.name = 'YamlSubsetError';
    this.line = line;
  }
}

/**
 * Strip an unquoted trailing comment (` # ...`) from a value string.
 * Preserves `#` inside quotes.
 */
function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unescapeDoubleQuoted(str, line) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\\') {
      i += 1;
      if (i >= str.length) throw new YamlSubsetError('unterminated escape sequence', line);
      const esc = str[i];
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === '"') out += '"';
      else if (esc === '\\') out += '\\';
      else throw new YamlSubsetError(`unsupported escape sequence "\\${esc}"`, line);
    } else {
      out += ch;
    }
  }
  return out;
}

function assertNoUnsupportedPrefixes(val, line) {
  if (/^[&*]/.test(val)) {
    throw new YamlSubsetError(`anchors and aliases are not supported: "${val}"`, line);
  }
  if (/^!/.test(val)) {
    throw new YamlSubsetError(`YAML tags are not supported: "${val}"`, line);
  }
  if (/^[|>][+-]?$/.test(val) || /^[|>][+-]?\s/.test(val)) {
    throw new YamlSubsetError(`block scalars are not supported: "${val}"`, line);
  }
  if (val.startsWith('{')) {
    throw new YamlSubsetError(`inline maps are not supported: "${val}"`, line);
  }
}

function parseScalar(raw, line) {
  const val = raw.trim();
  if (val === '') return '';
  assertNoUnsupportedPrefixes(val, line);

  if (val.startsWith('"')) {
    if (val.length < 2 || !val.endsWith('"')) {
      throw new YamlSubsetError('unterminated double-quoted string', line);
    }
    return unescapeDoubleQuoted(val.slice(1, -1), line);
  }
  if (val.startsWith("'")) {
    if (val.length < 2 || !val.endsWith("'")) {
      throw new YamlSubsetError('unterminated single-quoted string', line);
    }
    return val.slice(1, -1).replace(/''/g, "'");
  }

  if (val === 'true' || val === 'True' || val === 'TRUE') return true;
  if (val === 'false' || val === 'False' || val === 'FALSE') return false;
  if (val === 'null' || val === 'Null' || val === 'NULL' || val === '~') return null;

  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(val)) {
    return Number(val);
  }
  if (val.startsWith('[')) {
    return parseInlineArray(val, line);
  }
  if (/^[&*!|>{]/.test(val)) {
    throw new YamlSubsetError(`unsupported scalar syntax: "${val}"`, line);
  }
  // Reject unquoted inline mapping syntax like `a: b` inside a value
  if (/\s:\s|:$/.test(val)) {
    throw new YamlSubsetError(`nested mapping is not supported in scalar value: "${val}"`, line);
  }
  return val;
}

function parseInlineArray(raw, line) {
  if (!raw.endsWith(']')) {
    throw new YamlSubsetError('unterminated inline array', line);
  }
  const inner = raw.slice(1, -1).trim();
  if (inner === '') return [];

  const items = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      buf += ch;
      if (i + 1 < inner.length) {
        i += 1;
        buf += inner[i];
      }
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (ch === '[' && !inSingle && !inDouble) {
      throw new YamlSubsetError('nested arrays are not supported', line);
    }
    if (ch === '{' && !inSingle && !inDouble) {
      throw new YamlSubsetError('inline maps inside arrays are not supported', line);
    }
    if (ch === ',' && !inSingle && !inDouble) {
      const piece = buf.trim();
      if (piece === '') throw new YamlSubsetError('empty item in inline array', line);
      items.push(parseScalar(piece, line));
      buf = '';
      continue;
    }
    buf += ch;
  }

  if (inSingle || inDouble) {
    throw new YamlSubsetError('unterminated quote in inline array', line);
  }
  const tail = buf.trim();
  if (tail === '') throw new YamlSubsetError('trailing comma in inline array', line);
  items.push(parseScalar(tail, line));
  return items;
}

/**
 * Parse a minimal YAML subset into a plain top-level object.
 * @param {string} source
 * @returns {Record<string, unknown>}
 */
export function parseYamlSubset(source) {
  if (typeof source !== 'string') {
    throw new YamlSubsetError('input must be a string', 1);
  }

  const text = source.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  /** @type {Record<string, unknown>} */
  const result = {};
  let activeListKey = null;
  let listIndent = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    if (rawLine.includes('\t')) {
      throw new YamlSubsetError('tab characters are not allowed in indentation', lineNo);
    }

    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }

    if (trimmed === '---' || trimmed === '...') {
      throw new YamlSubsetError(`document marker "${trimmed}" is not supported`, lineNo);
    }

    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent > 0) {
      if (activeListKey === null) {
        throw new YamlSubsetError('unexpected indentation (nested maps are not supported)', lineNo);
      }
      if (!trimmed.startsWith('- ') && trimmed !== '-') {
        throw new YamlSubsetError('only single-level block sequence items ("- value") are supported', lineNo);
      }
      if (listIndent === null) {
        listIndent = indent;
      } else if (indent !== listIndent) {
        throw new YamlSubsetError('inconsistent block sequence indentation', lineNo);
      }
      const itemRaw = stripInlineComment(trimmed.slice(1));
      if (itemRaw === '') {
        throw new YamlSubsetError('empty block sequence item is not supported', lineNo);
      }
      if (/\s:\s|:$/.test(itemRaw) && !itemRaw.startsWith('"') && !itemRaw.startsWith("'")) {
        throw new YamlSubsetError('maps inside block sequences are not supported', lineNo);
      }
      /** @type {unknown[]} */ (result[activeListKey]).push(parseScalar(itemRaw, lineNo));
      continue;
    }

    // Top-level line resets any open block sequence.
    activeListKey = null;
    listIndent = null;

    if (trimmed.startsWith('- ') || trimmed === '-') {
      throw new YamlSubsetError('top-level sequence documents are not supported (expected mapping)', lineNo);
    }

    const colonIdx = rawLine.indexOf(':');
    if (colonIdx === -1) {
      throw new YamlSubsetError(`missing ":" separator in "${trimmed}"`, lineNo);
    }
    const key = rawLine.slice(0, colonIdx).trim();
    if (!key || !/^[A-Za-z0-9_.-]+$/.test(key)) {
      throw new YamlSubsetError(`invalid or unsupported mapping key "${key}"`, lineNo);
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new YamlSubsetError(`duplicate key "${key}"`, lineNo);
    }

    const afterColon = stripInlineComment(rawLine.slice(colonIdx + 1));
    if (afterColon === '') {
      // Allow empty value to start a single-level block sequence on the next line.
      // Peek ahead to verify whether next non-empty/non-comment line is an indented `- `.
      let nextIdx = idx + 1;
      while (nextIdx < lines.length) {
        const nt = lines[nextIdx].trim();
        if (nt === '' || nt.startsWith('#')) {
          nextIdx += 1;
          continue;
        }
        break;
      }
      if (nextIdx < lines.length) {
        const nextRaw = lines[nextIdx];
        const nextIndent = nextRaw.length - nextRaw.trimStart().length;
        const nextTrim = nextRaw.trim();
        if (nextIndent > 0 && (nextTrim.startsWith('- ') || nextTrim === '-')) {
          result[key] = [];
          activeListKey = key;
          listIndent = null;
          continue;
        }
        if (nextIndent > 0) {
          throw new YamlSubsetError(`nested mapping under "${key}" is not supported`, nextIdx + 1);
        }
      }
      result[key] = '';
      continue;
    }

    result[key] = parseScalar(afterColon, lineNo);
  }

  return result;
}
