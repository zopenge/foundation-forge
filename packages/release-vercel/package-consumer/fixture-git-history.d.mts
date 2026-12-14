export function git(cwd: string, ...args: string[]): string;
export function prepareFixtureGitHistory(root: string, cwd: string, remote: string,
  candidateFiles?: Readonly<Record<string, string>>,
  options?: Readonly<{ name?: string; email?: string; timeout?: number }>): Promise<{ initial: string; sha: string }>;
