/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { readFile, writeFile } from 'node:fs/promises';

const notices = [
  'triskell-react · MPL 2.0',
  'Source and upstream credits: https://github.com/valeria-org/triskell-react',
  await readFile('LICENSE', 'utf8'),
];
for (const name of ['react', 'react-dom', 'scheduler']) {
  notices.push(name, await readFile('node_modules/' + name + '/LICENSE', 'utf8'));
}
await writeFile('examples/dist/notices.txt', notices.join('\n\n'));
