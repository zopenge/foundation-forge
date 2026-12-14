import { access, readFile, readdir } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { parse } from 'yaml';

const ignored = new Set(['.git', '.tmp', 'tmp', 'coverage', 'dist', 'node_modules']);
const skillRoot = '.agents/skills';
const temporary = /(?:^|[^\w.-])(?:\.?tmp|%te?mp%|\$\{?(?:TMPDIR|TEMP|TMP)\}?)(?:[\\/]|(?=[`'"\s]|$))/iu;
const personal = /(?:^|[^\w])(?:[a-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:Users|home|root)\/|~\/|%USERPROFILE%[\\/])/iu;

function checkSkill(path, source) {
  const lines = source.split(/\r?\n/u);
  const location = lines.findIndex(line => temporary.test(line) || personal.test(line));
  if (location >= 0) throw new Error(`${path}:${location + 1} 技能不得引用临时路径或个人目录`);
  if (posix.basename(path) !== 'SKILL.md') return;
  const end = lines.indexOf('---', 1);
  let header;
  try {
    if (lines[0] === '---' && end > 1) header = parse(lines.slice(1, end).join('\n'));
  } catch (cause) {
    throw new Error(`${path} 技能元数据无效`, { cause });
  }
  const name = posix.basename(posix.dirname(path));
  if (header?.name !== name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) || name.length > 64
    || typeof header.description !== 'string' || !header.description.trim()) {
    throw new Error(`${path} 技能名称必须匹配目录，且须填写 description`);
  }
}

// 只收集仓库文档使用的 ATX 标题和行内链接。代码块中的演示不参与导航。
function readNavigation(source) {
  const anchors = new Set(), targets = [];
  let fence;
  for (const line of source.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    const heading = /^ {0,3}#{1,6}\s+(.+)$/u.exec(line)?.[1];
    if (heading) {
      const slug = heading.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').trim().toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-');
      let id = slug;
      for (let suffix = 1; anchors.has(id); suffix++) id = `${slug}-${suffix}`;
      anchors.add(id);
    }
    for (const match of line.matchAll(/`+[^`]*`+|\[[^\]]*\]\(([^)]+)\)/gu)) {
      if (match[1]) targets.push(match[1].trim());
    }
  }
  return { anchors, targets, links: new Set(), source };
}

async function collectPages(root, directory, pages) {
  const entries = await readdir(resolve(root, directory), { withFileTypes: true });
  if (posix.dirname(directory) === skillRoot && !entries.some(e => e.isFile() && e.name === 'SKILL.md')) {
    throw new Error(`${directory}/SKILL.md 缺少技能入口`);
  }
  for (const entry of entries) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      // 只排除仓库根的持久状态，源码内的同名目录仍要检查。
      const persistent = !directory && (process.platform === 'win32' ? entry.name.toLowerCase() : entry.name) === 'state';
      if (!persistent && !ignored.has(entry.name)) await collectPages(root, path, pages);
    } else if (entry.isFile() && /\.md$/iu.test(path)) {
      const source = await readFile(resolve(root, path), 'utf8');
      if (path.startsWith(`${skillRoot}/`)) checkSkill(path, source);
      pages.set(path, readNavigation(source));
    }
  }
}

function checkPackageGuides(pages, packages) {
  const guides = [...pages.keys()].filter(path => /^docs\/packages\/[^/]+\/[^/]+\.md$/u.test(path));
  for (const { name, directory } of packages) {
    const file = posix.basename(directory) + '.md';
    const matches = guides.filter(path => posix.basename(path) === file);
    if (matches.length !== 1) throw new Error(`${name} 需要唯一的 docs/packages/<domain>/${file}`);
    const [guide] = matches;
    const names = pages.get(guide).source.match(/(?:@[\w.-]+\/)?[\w-]+(?:\.[\w-]+)*/gu);
    if (!names?.includes(name)) throw new Error(`${guide} 缺少对应的包名 ${name}`);
    const domain = posix.join(posix.dirname(guide), 'README.md');
    for (const [from, to] of [['docs/README.md', domain], [domain, guide]]) {
      if (!pages.get(from)?.links.has(to)) throw new Error(`${from} 缺少直达链接 ${to}`);
    }
  }
}

export async function verifyDocumentationLinks(repositoryRoot, packages = []) {
  const pages = new Map();
  await collectPages(repositoryRoot, '', pages);
  for (const [path, page] of pages) {
    for (const target of page.targets) {
      if (/^(?:https?:|mailto:)/iu.test(target)) continue;
      const [file, anchor] = target.split('#', 2);
      const local = file ? posix.join(posix.dirname(path), decodeURIComponent(file).replaceAll('\\', '/')) : path;
      const destination = pages.get(local);
      if (!destination) {
        if (local.startsWith('../') || /^(?:state|\.?tmp)(?:\/|$)/iu.test(local) || /\.md$/iu.test(local)) {
          throw new Error(`${path} links to missing local target: ${target}`);
        }
        try { await access(resolve(repositoryRoot, local)); }
        catch (cause) { throw new Error(`${path} links to missing local target: ${target}`, { cause }); }
      }
      if (anchor && destination && !destination.anchors.has(decodeURIComponent(anchor))) {
        throw new Error(`${path} links to missing local heading: ${target}`);
      }
      page.links.add(local);
    }
  }
  checkPackageGuides(pages, packages);
}
