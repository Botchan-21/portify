export function stripTomlComment(rawLine) {
  let quote = "";
  let escaped = false;
  for (let i = 0; i < rawLine.length; i++) {
    const char = rawLine[i];
    if (escaped) {
      escaped = false;
    } else if (quote === '"' && char === "\\") {
      escaped = true;
    } else if ((char === '"' || char === "'") && (!quote || quote === char)) {
      quote = quote ? "" : char;
    } else if (char === "#" && !quote) {
      return rawLine.slice(0, i);
    }
  }
  return rawLine;
}

export function parseTomlString(rawValue) {
  if (rawValue.startsWith('"')) {
    try {
      const parsed = JSON.parse(rawValue);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  return rawValue.startsWith("'") && rawValue.endsWith("'") ? rawValue.slice(1, -1) : null;
}
