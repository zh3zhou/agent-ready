/**
 * Parse JSON or the dependency-free YAML subset supported by agent-ready.
 *
 * @param {string} text
 * @param {string} [label]
 * @returns {unknown}
 */
export function parseStructuredText(text, label = "Structured input") {
  try {
    const parsed = JSON.parse(text);
    assertSafeStructuredValue(parsed, label);
    return parsed;
  } catch (error) {
    try {
      const parsed = parseYamlSubset(text);
      assertSafeStructuredValue(parsed, label);
      return parsed;
    } catch (yamlError) {
      throw new Error(`${label} must be valid JSON or supported YAML. JSON: ${error.message}. YAML: ${yamlError.message}`);
    }
  }
}

function parseYamlSubset(text) {
  const lines = normalizeYamlLines(text);
  if (!lines.length) return {};
  const [value, nextIndex] = parseYamlBlock(lines, 0, lines[0].indent);
  if (nextIndex < lines.length) {
    throw new Error(`Unexpected content on line ${lines[nextIndex].lineNumber}.`);
  }
  return value;
}

function normalizeYamlLines(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    if (/^\s*$/.test(rawLine)) return;
    if (/^\s*\t/.test(rawLine)) {
      throw new Error(`Tabs are not supported for indentation on line ${index + 1}.`);
    }
    const withoutComment = stripYamlComment(rawLine).replace(/\s+$/, "");
    if (!withoutComment.trim()) return;
    const indent = withoutComment.match(/^ */)[0].length;
    const content = withoutComment.trimStart();
    if (content === "---" || content === "...") {
      throw new Error(`YAML document markers are not supported on line ${index + 1}.`);
    }
    lines.push({
      indent,
      content,
      lineNumber: index + 1
    });
  });
  return lines;
}

function stripYamlComment(line) {
  let singleQuoted = false;
  let doubleQuoted = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (doubleQuoted && char === "\\") {
      escaped = true;
      continue;
    }
    if (!doubleQuoted && char === "'") singleQuoted = !singleQuoted;
    if (!singleQuoted && char === "\"") doubleQuoted = !doubleQuoted;
    if (!singleQuoted && !doubleQuoted && char === "#" && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index);
    }
  }
  return line;
}

function parseYamlBlock(lines, index, indent) {
  if (index >= lines.length) return [{}, index];
  return lines[index].content.startsWith("- ")
    ? parseYamlArray(lines, index, indent)
    : parseYamlObject(lines, index, indent);
}

function parseYamlObject(lines, index, indent) {
  const object = {};
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent < indent) break;
    if (line.indent > indent) {
      throw new Error(`Unexpected indentation on line ${line.lineNumber}.`);
    }
    if (line.content.startsWith("- ")) break;
    const { key, value, hasValue } = parseYamlPair(line.content, line.lineNumber);
    assertUniqueMappingKey(object, key, line.lineNumber);
    if (hasValue) {
      object[key] = parseYamlScalar(value, line.lineNumber);
      index += 1;
      continue;
    }
    if (index + 1 < lines.length && lines[index + 1].indent > line.indent) {
      const [child, nextIndex] = parseYamlBlock(lines, index + 1, lines[index + 1].indent);
      object[key] = child;
      index = nextIndex;
    } else {
      object[key] = {};
      index += 1;
    }
  }
  return [object, index];
}

function parseYamlArray(lines, index, indent) {
  const array = [];
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent < indent) break;
    if (line.indent > indent) {
      throw new Error(`Unexpected indentation on line ${line.lineNumber}.`);
    }
    if (!line.content.startsWith("- ")) break;
    const valueText = line.content.slice(2).trim();
    if (!valueText) {
      if (index + 1 < lines.length && lines[index + 1].indent > line.indent) {
        const [child, nextIndex] = parseYamlBlock(lines, index + 1, lines[index + 1].indent);
        array.push(child);
        index = nextIndex;
      } else {
        array.push(null);
        index += 1;
      }
      continue;
    }

    if (hasYamlPair(valueText)) {
      const item = {};
      const { key, value, hasValue } = parseYamlPair(valueText, line.lineNumber);
      assertUniqueMappingKey(item, key, line.lineNumber);
      index += 1;
      if (hasValue) {
        item[key] = parseYamlScalar(value, line.lineNumber);
      } else if (index < lines.length && lines[index].indent > line.indent) {
        const [child, nextIndex] = parseYamlBlock(lines, index, lines[index].indent);
        item[key] = child;
        index = nextIndex;
      } else {
        item[key] = {};
      }
      while (index < lines.length && lines[index].indent > line.indent) {
        const [extra, nextIndex] = parseYamlBlock(lines, index, lines[index].indent);
        if (Array.isArray(extra) || !extra || typeof extra !== "object") {
          throw new Error(`List item on line ${line.lineNumber} has unsupported nested content.`);
        }
        for (const [extraKey, extraValue] of Object.entries(extra)) {
          assertUniqueMappingKey(item, extraKey, lines[index].lineNumber);
          item[extraKey] = extraValue;
        }
        index = nextIndex;
      }
      array.push(item);
      continue;
    }

    array.push(parseYamlScalar(valueText, line.lineNumber));
    index += 1;
    if (index < lines.length && lines[index].indent > line.indent) {
      throw new Error(`Scalar list item on line ${line.lineNumber} cannot have nested content.`);
    }
  }
  return [array, index];
}

function parseYamlPair(content, lineNumber) {
  const colonIndex = findYamlMappingColon(content);
  if (colonIndex < 0) {
    throw new Error(`Expected "key: value" mapping on line ${lineNumber}.`);
  }
  const rawKey = content.slice(0, colonIndex).trim();
  if (!rawKey) throw new Error(`Missing mapping key on line ${lineNumber}.`);
  const value = content.slice(colonIndex + 1).trim();
  return {
    key: parseYamlKey(rawKey, lineNumber),
    value,
    hasValue: value.length > 0
  };
}

function hasYamlPair(content) {
  return findYamlMappingColon(content) >= 0;
}

function findYamlMappingColon(content) {
  let singleQuoted = false;
  let doubleQuoted = false;
  let escaped = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (doubleQuoted && char === "\\") {
      escaped = true;
      continue;
    }
    if (!doubleQuoted && char === "'") singleQuoted = !singleQuoted;
    if (!singleQuoted && char === "\"") doubleQuoted = !doubleQuoted;
    if (!singleQuoted && !doubleQuoted && char === ":" && (index === content.length - 1 || /\s/.test(content[index + 1]))) {
      return index;
    }
  }
  return -1;
}

function parseYamlKey(rawKey, lineNumber) {
  if (rawKey.startsWith("\"") || rawKey.startsWith("'")) {
    const key = parseYamlScalar(rawKey, lineNumber);
    if (typeof key !== "string") throw new Error(`Mapping key on line ${lineNumber} must be a string.`);
    return assertSafeMappingKey(key, lineNumber);
  }
  if (rawKey === "<<") {
    throw new Error(`YAML merge keys are not supported on line ${lineNumber}.`);
  }
  if (rawKey.startsWith("&") || rawKey.startsWith("*")) {
    throw new Error(`YAML anchors and aliases are not supported on line ${lineNumber}.`);
  }
  if (rawKey.startsWith("!")) {
    throw new Error(`Custom YAML tags are not supported on line ${lineNumber}.`);
  }
  return assertSafeMappingKey(rawKey, lineNumber);
}

function parseYamlScalar(value, lineNumber) {
  if (value === "") return "";
  if (value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("\"")) return parseYamlDoubleQuotedScalar(value, lineNumber);
  if (value.startsWith("'")) return parseYamlSingleQuotedScalar(value, lineNumber);
  if (/^[|>][+-]?\d*$/.test(value)) {
    throw new Error(`YAML block scalars are not supported on line ${lineNumber}.`);
  }
  if (hasYamlAnchorOrAlias(value)) {
    throw new Error(`YAML anchors and aliases are not supported on line ${lineNumber}.`);
  }
  if (value.startsWith("!")) {
    throw new Error(`Custom YAML tags are not supported on line ${lineNumber}.`);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    return parseYamlInlineArray(value, lineNumber);
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    try {
      const parsed = JSON.parse(value);
      assertSafeStructuredValue(parsed, `Inline object on line ${lineNumber}`);
      return parsed;
    } catch (error) {
      throw new Error(`Inline objects must be JSON-compatible on line ${lineNumber}: ${error.message}`);
    }
  }
  return value;
}

function assertUniqueMappingKey(object, key, lineNumber) {
  if (Object.hasOwn(object, key)) {
    throw new Error(`Duplicate mapping key "${key}" on line ${lineNumber}.`);
  }
}

function assertSafeMappingKey(key, lineNumber) {
  if (["__proto__", "prototype", "constructor"].includes(key)) {
    throw new Error(`Unsafe mapping key "${key}" is not supported on line ${lineNumber}.`);
  }
  return key;
}

function assertSafeStructuredValue(value, label, seen = new Set()) {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw new Error(`${label} cannot contain cyclic values.`);
  seen.add(value);
  if (!Array.isArray(value)) {
    for (const key of Object.keys(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) {
        throw new Error(`${label} contains unsafe mapping key "${key}".`);
      }
    }
  }
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    assertSafeStructuredValue(child, label, seen);
  }
  seen.delete(value);
}

function parseYamlDoubleQuotedScalar(value, lineNumber) {
  let escaped = false;
  let closingIndex = -1;
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "\"") {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex < 0) {
    throw new Error(`Unterminated double-quoted string on line ${lineNumber}.`);
  }
  if (value.slice(closingIndex + 1).trim()) {
    throw new Error(`Unexpected content after double-quoted string on line ${lineNumber}.`);
  }
  try {
    return JSON.parse(value.slice(0, closingIndex + 1));
  } catch (error) {
    throw new Error(`Invalid double-quoted string on line ${lineNumber}: ${error.message}`);
  }
}

function parseYamlSingleQuotedScalar(value, lineNumber) {
  let closingIndex = -1;
  for (let index = 1; index < value.length; index += 1) {
    if (value[index] !== "'") continue;
    if (value[index + 1] === "'") {
      index += 1;
      continue;
    }
    closingIndex = index;
    break;
  }
  if (closingIndex < 0) {
    throw new Error(`Unterminated single-quoted string on line ${lineNumber}.`);
  }
  if (value.slice(closingIndex + 1).trim()) {
    throw new Error(`Unexpected content after single-quoted string on line ${lineNumber}.`);
  }
  return value.slice(1, closingIndex).replace(/''/g, "'");
}

function hasYamlAnchorOrAlias(value) {
  return /(^|\s)[&*][A-Za-z0-9_-]+(?=$|\s)/.test(value);
}

function parseYamlInlineArray(value, lineNumber) {
  try {
    return JSON.parse(value);
  } catch {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return splitInlineArray(inner, lineNumber).map((item) => parseYamlScalar(item.trim(), lineNumber));
  }
}

function splitInlineArray(value, lineNumber) {
  const items = [];
  let current = "";
  let singleQuoted = false;
  let doubleQuoted = false;
  let escaped = false;
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (doubleQuoted && char === "\\") {
      current += char;
      escaped = true;
      continue;
    }
    if (!doubleQuoted && char === "'") singleQuoted = !singleQuoted;
    if (!singleQuoted && char === "\"") doubleQuoted = !doubleQuoted;
    if (!singleQuoted && !doubleQuoted && ["[", "{"].includes(char)) depth += 1;
    if (!singleQuoted && !doubleQuoted && ["]", "}"].includes(char)) depth -= 1;
    if (!singleQuoted && !doubleQuoted && depth === 0 && char === ",") {
      items.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (singleQuoted || doubleQuoted || depth !== 0) {
    throw new Error(`Invalid inline array on line ${lineNumber}.`);
  }
  items.push(current);
  return items;
}
