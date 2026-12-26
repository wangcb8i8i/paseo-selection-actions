export function countChars(text: string): number {
  return Array.from(text).length;
}

const FENCE_LINE = /^\s*(`{3,}|~{3,})/;

/** Applies `transform` to the text outside fenced code blocks, leaving fences intact. */
export function mapOutsideFences(text: string, transform: (chunk: string) => string): string {
  const out: string[] = [];
  let buffer: string[] = [];
  let fence: { char: string; length: number } | null = null;
  const flush = () => {
    if (buffer.length === 0) return;
    out.push(transform(buffer.join("\n")));
    buffer = [];
  };
  for (const line of text.split("\n")) {
    const match = FENCE_LINE.exec(line);
    if (!fence) {
      if (match) {
        flush();
        const marker = match[1] ?? "```";
        fence = { char: marker[0] ?? "`", length: marker.length };
        out.push(line);
      } else {
        buffer.push(line);
      }
      continue;
    }
    out.push(line);
    if (match && match[1]?.[0] === fence.char && match[1].length >= fence.length) {
      const rest = line.trim().slice(match[1].length).trim();
      if (rest === "") fence = null;
    }
  }
  flush();
  return out.join("\n");
}

export function collapseBlankLinesOutsideFences(text: string): string {
  return mapOutsideFences(text, (chunk) => chunk.replace(/\n{3,}/g, "\n\n"));
}
