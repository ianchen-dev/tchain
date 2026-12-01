// Run from any directory; prints a new isolated workspace path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tchain-multigraph-e2e-'));
const graphs = path.join(workspace, '.thoughtchain', 'graphs');
fs.mkdirSync(graphs, { recursive: true });
for (const id of ['e2e-main', 'e2e-child']) {
  fs.copyFileSync(path.join(fixtures, `${id}.json`), path.join(graphs, `${id}.tgraph.json`));
}
fs.writeFileSync(path.join(graphs, 'e2e-broken.tgraph.json'), '{ broken e2e json');
console.log(workspace);
