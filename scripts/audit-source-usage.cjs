// Walk both checkouts. Use --write to refresh the checked-in snapshot.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

const workspace = path.resolve(__dirname, '../..');
const posix = path.posix;
const graph = new Map();
const commandReferences = {};
const componentConfig = JSON.parse(
  fs.readFileSync(path.join(workspace, 'frontend/components.json'), 'utf8'),
);
const tailwindConfig = posix.join('frontend', componentConfig.tailwind.config);
const mobileCommands = Object.values(
  JSON.parse(
    fs.readFileSync(path.join(workspace, 'frontend/android/package.json')),
  ).scripts,
);
const source = /\.(?:[cm]?[jt]s|[jt]sx)$/;
for (const project of ['backend', 'frontend']) {
  const cwd = path.join(workspace, project);
  const commands = Object.values(
    JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'))).scripts,
  );
  const listing = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd },
  );
  for (const name of listing.toString().split('\0')) {
    if (
      /^(?:\.github\/workflows\/.*\.ya?ml|deploy\/.*\.sh|test\/jest-e2e\.json|README\.md)$/.test(
        name,
      )
    ) {
      const reference = path.join(cwd, name);
      if (fs.existsSync(reference))
        commands.push(fs.readFileSync(reference, 'utf8'));
    }
    if (
      !source.test(name) ||
      !/^(?:src\/|test\/|e2e\/|scripts\/|deploy\/|android\/(?:src|scripts)\/|desktop\/|public\/[^/]+$|[^/]+$)/.test(
        name,
      )
    )
      continue;
    const file = project + '/' + name;
    if (fs.existsSync(path.join(workspace, file))) graph.set(file, []);
  }
  commandReferences[project] = commands.join('\n');
}

function entry(file) {
  if (file === tailwindConfig) return 'tooling';
  if (/\.d\.ts$/.test(file)) return 'declaration';
  if (
    /\.(?:spec|test|e2e-spec)\.[cm]?[jt]sx?$/.test(file) ||
    /\/(?:jest|vitest|playwright)\.config\./.test(file) ||
    file === 'backend/test/setup-e2e.ts'
  )
    return 'test';
  if (/^backend\/src\/(?:main\.ts$|.*\.entit(?:y|ies)\.ts$)/.test(file))
    return 'application';
  if (
    /^frontend\/(?:next\.config\.ts$|desktop\/main\.cjs$|src\/(?:pages\/|proxy\.ts$)|android\/src\/app\/)/.test(
      file,
    )
  )
    return 'application';
  if (
    /^frontend\/src\/app\//.test(file) &&
    !/\/_[^/]+\//.test(file) &&
    /^(?:page|layout|loading|error|not-found|global-error|global-not-found|route|template|default|manifest|sitemap|robots|icon|apple-icon|opengraph-image|twitter-image)\.[jt]sx?$/.test(
      posix.basename(file),
    )
  )
    return 'application';
  if (
    [
      'frontend/public/sw.js',
      'frontend/public/hrms-accent-bootstrap.js',
    ].includes(file)
  )
    return 'application';
  if (/\/(?:eslint|postcss)\.config\.[cm]?js$/.test(file)) return 'tooling';
  if (
    /^backend\/src\/database\/(?:migrations\/|data-source\.ts$|factories\/.*\.factory\.ts$)/.test(
      file,
    )
  )
    return 'tooling';
  const [project, ...parts] = file.split('/');
  const name = parts.join('/');
  if (
    name.startsWith('android/') &&
    mobileCommands.some((command) =>
      command.includes(name.slice('android/'.length)),
    )
  )
    return 'tooling';
  const built = name.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js');
  if (
    commandReferences[project].includes(name) ||
    commandReferences[project].includes(built)
  )
    return 'tooling';
}

const unresolved = [];
for (const [file, dependencies] of graph) {
  const code = fs.readFileSync(path.join(workspace, file), 'utf8');
  const imports = ts.preProcessFile(code, true, true).importedFiles;
  // Test harnesses also spawn helper programs using literal path segments.
  for (const match of code.matchAll(
    /\b(?:join|resolve)\(\s*__dirname((?:\s*,\s*['"][^'"]+['"])+)\s*,?\s*\)/g,
  )) {
    const parts = [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map(
      (part) => part[1],
    );
    const child = posix.join(posix.dirname(file), ...parts);
    if (graph.has(child)) dependencies.push(child);
  }
  for (const { fileName: name } of imports) {
    let base;
    if (name.startsWith('.')) base = posix.join(posix.dirname(file), name);
    else if (name.startsWith('@/') && file.startsWith('frontend/'))
      base = posix.join(
        file.startsWith('frontend/android/')
          ? 'frontend/android/src'
          : 'frontend/src',
        name.slice(2),
      );
    else if (name.startsWith('src/') && file.startsWith('backend/'))
      base = posix.join('backend', name);
    else continue;
    if (/\.(?:css|json|png|svg|jpg|webp|ttf|woff2?)$/i.test(name)) continue;
    if (base.includes('/node_modules/')) continue;
    if (base.startsWith('backend/dist/'))
      base = base.replace('backend/dist/', 'backend/src/');
    const candidates = [base];
    const stem = base.replace(/\.[cm]?js$/, '');
    for (const ext of [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.cjs',
      '.mjs',
      '.cts',
      '.mts',
      '.d.ts',
    ]) {
      candidates.push(stem + ext, posix.join(base, 'index' + ext));
      if (file.startsWith('frontend/android/')) {
        for (const platform of ['android', 'ios', 'native', 'web']) {
          const variant = stem + '.' + platform + ext;
          if (graph.has(variant)) dependencies.push(variant);
        }
      }
    }
    const resolved = candidates.find((candidate) => graph.has(candidate));
    if (resolved) dependencies.push(resolved);
    else unresolved.push({ file, specifier: name });
  }
}

const files = [...graph.keys()].sort();
const groups = {};
const assigned = new Set();
for (const kind of ['application', 'tooling', 'test', 'declaration']) {
  const queue = files.filter((file) => entry(file) === kind);
  groups[kind] = [];
  while (queue.length) {
    const file = queue.pop();
    if (assigned.has(file)) continue;
    assigned.add(file);
    groups[kind].push(file);
    queue.push(...graph.get(file));
  }
  groups[kind].sort();
}
groups.review = files.filter((file) => !assigned.has(file));
const reviewImporters = new Map(groups.review.map((file) => [file, []]));
for (const file of files) {
  for (const dependency of new Set(graph.get(file))) {
    reviewImporters.get(dependency)?.push(file);
  }
}
const counts = Object.fromEntries(
  Object.entries(groups).map(([key, value]) => [key, value.length]),
);
const inventory = JSON.stringify(
  {
    scope:
      'Git-visible JS/TS in application, desktop/mobile, tests, deploy and script directories, root files and top-level public JS. Includes literal imports, re-exports, requires, type dependencies and Metro platform variants. Tooling roots include the Tailwind config named in frontend/components.json, package scripts and file paths in workflows, deployment shell scripts, Jest configuration and the repository README. Reachability does not establish runtime use. Review includes entry points referenced by strings, other tools, or external consumers.',
    counts,
    groups,
    reviewImporters: Object.fromEntries(reviewImporters),
    unresolved,
  },
  null,
  2,
);
if (process.argv.includes('--write')) {
  fs.writeFileSync(
    path.join(__dirname, '../docs/source-usage.json'),
    inventory + '\n',
  );
  console.log(counts);
} else {
  console.log(inventory);
}
