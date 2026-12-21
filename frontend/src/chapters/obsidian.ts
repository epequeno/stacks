function buildObsidianUri(
  action: "open" | "new",
  vault: string,
  folder: string,
  filename: string,
): string {
  const file = `${folder}/${filename}`;
  return `obsidian://${action}?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
}

export function buildObsidianOpenUri(
  vault: string,
  folder: string,
  filename: string,
): string {
  return buildObsidianUri("open", vault, folder, filename);
}

export function buildObsidianNewUri(
  vault: string,
  folder: string,
  filename: string,
): string {
  return buildObsidianUri("new", vault, folder, filename);
}

export function obsidianDestinationPath(
  vault: string,
  folder: string,
  filename: string,
): string {
  return `${vault}/${folder}/${filename}`;
}
