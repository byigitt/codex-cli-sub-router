const CREDENTIAL_KEYS = new Set([
  "cli_auth_credentials_store",
  "mcp_oauth_credentials_store",
]);

export function buildManagedConfig(primarySource, targetSource = "") {
  const primaryBlocks = splitTomlBlocks(primarySource);
  const targetProjects = splitTomlBlocks(targetSource).filter((block) => isProjectSection(block.header));
  const shared = primaryBlocks.filter((block) => !isProjectSection(block.header));

  if (shared.length === 0 || shared[0].header !== null) shared.unshift({ header: null, lines: [] });
  shared[0] = {
    header: null,
    lines: shared[0].lines.filter((line) => !isCredentialAssignment(line)),
  };

  const forced = [
    'cli_auth_credentials_store = "file"',
    'mcp_oauth_credentials_store = "file"',
  ];
  const body = [...forced, ...shared.flatMap(renderBlock), ...targetProjects.flatMap(renderBlock)]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `${body}\n`;
}

function splitTomlBlocks(source) {
  const blocks = [{ header: null, lines: [] }];
  for (const line of String(source || "").split(/\r?\n/)) {
    const match = /^\s*(\[{1,2})(.+?)(\]{1,2})\s*(?:#.*)?$/.exec(line);
    if (match && match[1].length === match[3].length) {
      blocks.push({ header: match[2].trim(), headerLine: line, lines: [] });
    } else {
      blocks.at(-1).lines.push(line);
    }
  }
  return blocks;
}

function renderBlock(block) {
  if (block.header === null) return block.lines;
  return [block.headerLine, ...block.lines];
}

function isProjectSection(header) {
  return header === "projects" || header?.startsWith("projects.");
}

function isCredentialAssignment(line) {
  const match = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
  return Boolean(match && CREDENTIAL_KEYS.has(match[1]));
}
